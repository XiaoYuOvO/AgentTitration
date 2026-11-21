import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { AddDriver } from "../../src/application/tasks/transfer/add-driver.js";
import { AddIntakeErrorCode } from "../../src/application/tasks/transfer/add-intake-context.js";
import { AddExecutionCode as Code, AddExecutionStatus as Status } from "../../src/application/tasks/transfer/add-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addDriverRuntime as setup } from "../fixtures/add-driver.js";
import { fixtureId } from "../fixtures/action-context.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime) { const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } }
async function execute(env: Runtime, actor = env.actor) { await env.ping(); return actor.execute(env.currentRequest()); }
async function finish(env: Runtime, actor = env.actor) { let result = await execute(env, actor);
  while (result.status === Status.Waiting) { env.setTime(Date.parse(result.deadline_at)); result = await execute(env, actor); } return result; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add driver failure.", write_outcome: WriteOutcome.Uncertain };
describe("首次完整添加驱动", () => {
  it("三次前清洗后完成添加，中间无重复定位且私存拒绝篡改循环", async () => {
    const env = await setup({ skip: false, pre_count: 3 }); let rejected = false;
    try {
      const commit = env.writer.commit.bind(env.writer);
      vi.spyOn(env.writer, "commit").mockImplementation(async draft => {
        if (!rejected && draft.event_type === JournalEventType.AddLifecycleCommitted && "operation" in draft.payload && draft.payload.operation === AddLifecycleOperation.ContinuePreClean) {
          for (const [key, value] of [["cycle_index", 99], ["stage", CleanStage.Aspirate]] as const) {
            const altered = structuredClone(draft), replacement = altered.changes[0]?.replacement;
            if (replacement?.entity_kind !== EntityKind.Task) throw new Error("Task required.");
            const progress = replacement.value.progress;
            if (progress?.action !== ActionType.Add || !progress.clean_progress) throw new Error("Pre-clean required.");
            Reflect.set(progress.clean_progress, key, value); expect((await commit(altered)).status).toBe(WriteStatus.Rejected);
          }
          const stale = structuredClone(draft); Reflect.set(stale.payload, "expected_inventory_version", draft.payload.expected_inventory_version + 1);
          expect((await commit(stale)).status).toBe(WriteStatus.Rejected); rejected = true;
        }
        return commit(draft);
      });
      expect(await finish(env)).toMatchObject({ status: Status.Succeeded }); expect(rejected).toBe(true);
      const lines = records(env), cycles = lines.filter(record => record.payload.operation === AddLifecycleOperation.ContinuePreClean);
      expect(cycles.map(record => record.payload.changes[0].replacement.value.progress.clean_progress.cycle_index)).toEqual([1, 2]);
      expect(lines.filter(record => record.record_seq > cycles[0].record_seq && record.record_seq < cycles[1].record_seq
        && [NativeOperation.MoveZ, NativeOperation.MoveXy].includes(record.payload.command?.operation))).toHaveLength(0);
      expect(env.current().task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
      expect(env.writer.readInventory(fixtureId(43))?.value.remaining).toEqual({ numerator: "98882500", denominator: "1" }); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("前置循环提交同步失败保留首轮LiftAfter并阻止下一次取液", async () => {
    const env = await setup({ skip: false, pre_count: 2 });
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.payload.operation === AddLifecycleOperation.ContinuePreClean) env.files.syncFault = fault; };
      const result = await finish(env); expect(result.status).toBe(Status.Blocked);
      expect(env.current().task.value).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "0" }], progress: { stage: AddStage.PreClean,
        clean_progress: { stage: CleanStage.LiftAfter, cycle_index: 0, cycle_count: 2 } } });
      expect(env.writer.readInventory(fixtureId(43))?.value.remaining).toEqual({ numerator: "99627500", denominator: "1" });
    } finally { await env.close(); }
  }, 90000);
  it.each([{ skip: true, post_count: 0, following_wait: false }, { skip: false, post_count: 2, following_wait: false },
    { skip: true, post_count: 0, following_wait: true }])("完整添加：跳过=$skip，后清洗=$post_count，后续动作=$following_wait", async configuration => {
    const env = await setup(configuration), submit = vi.spyOn(env.port, "submit");
    try {
      let result = await execute(env), waits = 0;
      while (result.status === Status.Waiting) {
        waits++; await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
        expect(result.remaining_ms).toBe(500); expect(env.actor.status()).toMatchObject({ blocked: false, active: false, deadline_at: result.deadline_at });
        expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, deadline_at: result.deadline_at, remaining_ms: 500 });
        env.setTime(Date.parse(result.deadline_at) - 1); expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, remaining_ms: 1 });
        expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).toHaveBeenCalledTimes(calls);
        env.setTime(Date.parse(result.deadline_at)); env.resumeHeartbeat(); result = await execute(env);
      }
      expect(result.status).toBe(Status.Succeeded); expect(waits).toBe(configuration.skip ? 0 : 3); if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      const after = views(env); expect(result.task).toEqual(after.task);
      expect(after.task.value).toMatchObject({ status: configuration.following_wait ? TaskStatus.Running : TaskStatus.Succeeded, action_index: configuration.following_wait ? 1 : 0,
        inflight_unit: null, budgets: [{ used_steps: "100", reserved_steps: "0" }] });
      if (configuration.following_wait) expect(after.task.value).toMatchObject({ progress: null, finished_at: null });
      else expect(after.task.value.progress).toMatchObject({ stage: AddStage.Done, completed: true, delivered_steps: "100" });
      expect(after.device.value.resources.Z.position.value).toBe(0); expect(after.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Known);
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9997500", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(env.writer.readInventory(fixtureId(43))?.value).toMatchObject({ remaining: { numerator: configuration.skip ? "100000000" : "98882500", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel)).toHaveLength(configuration.skip ? 0 : 3);
      const last = records(env).at(-1); expect(last.payload.operation).toBe(AddLifecycleOperation.Complete); expect(result.receipt.event_id).toBe(last.event_id);
      expect(env.actor.status()).toMatchObject({ active: false, blocked: false, stage: AddStage.Done, deadline_at: null }); replay(env);
      Reflect.set(result.task.value, "task_version", 0); expect(env.current().task).toEqual(after.task);
    } finally { await env.close(); }
  }, 90000);
  it.each([false, true])("检查保存暂停且零发送，锁定=%s", async locked => {
    const env = await setup(locked ? { unknown_contents: true } : { nonempty: true }), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), result = await env.actor.execute(env.currentRequest()); expect(result.status).toBe(Status.Paused);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: AddStage.Inspect }, pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed } });
      expect(env.current().device).toEqual(before.device); expect(views(env).inventories).toEqual(before.inventories); expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit).not.toHaveBeenCalled(); expect(env.actor.status()).toMatchObject({ active: false, blocked: false }); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it("旧任务版本及错误父节点在写入和发送前拒绝", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), bytes = Buffer.from(env.files.bytes), request = env.currentRequest();
      expect(await env.actor.execute({ ...request, expected_task_version: request.expected_task_version + 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.actor.execute({ ...request, identity: { ...request.identity, node_id: "bad" } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  }, 60000);
  it("库存只够部分量时完成可执行批次，再在 Source 保留已确认量", async () => {
    const env = await setup({ partial_stock: true }), submit = vi.spyOn(env.port, "submit");
    try {
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: AddIntakeErrorCode.PreconditionFailed });
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, budgets: [{ used_steps: "50", reserved_steps: "0" }],
        progress: { stage: AddStage.Source, delivered_steps: "50", batch_index: 1, batch_steps: "0", transfer_progress: null } });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "0", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.PumpMove)).toHaveLength(2); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it.each([{ skip: true, post_count: 0 }, { skip: false, post_count: 1 }])("三批添加末批1脉冲：跳过=$skip，后清洗=$post_count", async configuration => {
    const env = await setup({ ...configuration, volume_ml: 2.500025, capacity_nl: "1250000" });
    try {
      expect(await finish(env)).toMatchObject({ status: Status.Succeeded }); const saved = views(env), lines = records(env);
      expect(saved.task.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [{ used_steps: "100001", reserved_steps: "0" }],
        progress: { stage: AddStage.Done, batch_index: 2, delivered_steps: "100001", completed: true } });
      expect(lines.filter(record => record.payload.operation === AddLifecycleOperation.PrepareIntake).map(record => record.payload.changes[0].replacement.value.progress.batch_steps)).toEqual(["50000", "50000", "1"]);
      expect(lines.filter(record => record.payload.operation === AddLifecycleOperation.FinishBatch).map(record => record.payload.changes[0].replacement.value.progress.stage)).toEqual([AddStage.Source, AddStage.Source, AddStage.PostClean]);
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "7499975", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(env.writer.readInventory(fixtureId(43))?.value.remaining).toEqual({ numerator: configuration.skip ? "100000000" : "99255000", denominator: "1" });
      expect(saved.device.value.resources.Z.position.value).toBe(0); expect(saved.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" }); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("第二批UNKNOWN取液保留首批预算和本批库存预留", async () => {
    const env = await setup({ volume_ml: 2.5, capacity_nl: "1250000" }), submit = vi.spyOn(env.port, "submit"); let pumps = 0;
    try {
      const actor = new AddDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove && observation.result.result_code === TerminalCode.Ok && ++pumps === 3)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await finish(env, actor)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, budgets: [{ used_steps: "50000", reserved_steps: "0" }],
        progress: { stage: AddStage.Aspirate, batch_index: 1, delivered_steps: "50000" } });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "8750000", denominator: "1" }, reserved: { numerator: "1250000", denominator: "1" } });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.PumpMove)).toHaveLength(3); replay(env);
    } finally { await env.close(); }
  }, 90000);
  it("检查同步前保留 Accepted，拒绝忙碌并隔离请求与快照引用", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit"), request = env.currentRequest(), before = views(env);
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.actor.execute(request);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(request.identity, "node_id", randomUUID()); Reflect.set(env.options.snapshot_refs, "config_hash", "b".repeat(64)); env.files.beforeSync = null; released.release();
      expect((await pending).status).toBe(Status.Succeeded);
      expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent).every(record => record.payload.snapshot_refs.config_hash === before.task.value.snapshot.content_hash)).toBe(true); replay(env);
    } finally { released.release(); await pending; await env.close(); }
  }, 60000);
  it.each([AddLifecycleOperation.Inspect, AddLifecycleOperation.PrepareTarget, AddLifecycleOperation.Complete])("$0 同步失败停止后续阶段", async operation => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let injected = false;
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.payload.operation === operation) { injected = true; env.files.syncFault = fault; } };
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: Code.LifecycleNotDurable }); expect(injected).toBe(true);
      const calls = submit.mock.calls.length; expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(calls);
      expect(env.current().task.value.status).toBe(operation === AddLifecycleOperation.Inspect ? TaskStatus.Accepted : TaskStatus.Running);
      expect(env.current().task.value.budgets[0]?.used_steps).toBe(operation === AddLifecycleOperation.Complete ? "100" : "0");
    } finally { await env.close(); }
  }, 60000);
  it("UNKNOWN 药品取液保留预留并阻止目标排液", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const actor = new AddDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove && observation.result.result_code === TerminalCode.Ok)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await finish(env, actor)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, budgets: [{ used_steps: "0", reserved_steps: "0" }], progress: { stage: AddStage.Aspirate } });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "10000000", denominator: "1" }, reserved: { numerator: "2500", denominator: "1" } });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.PumpMove)).toHaveLength(1);
      expect(records(env).some(record => record.payload.operation === AddLifecycleOperation.PrepareTarget)).toBe(false); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it.each([false, true])("跨等待代次变化阻塞，通信变化=%s", async communication => {
    const env = await setup({ skip: false });
    try {
      const result = await execute(env); if (result.status !== Status.Waiting) throw new Error(JSON.stringify(result));
      await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.setTime(Date.parse(result.deadline_at));
      if (communication) { const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() }); }
      else { const authorization = env.policy.authorization(); env.policy.authorization = () => ({ ...authorization, storage_epoch: authorization.storage_epoch + 1 }); }
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: communication ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  }, 60000);
});
