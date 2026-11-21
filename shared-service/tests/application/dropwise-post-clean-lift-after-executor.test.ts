import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { DropwiseCompletionDraftSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseCompletionDraft } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwisePostCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { PostCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionStatus as Status, WaterPositionExecutionCode as Code } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { dropwisePostCleanLiftAfterRuntime as setup } from "../fixtures/dropwise-post-clean-lift-after.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
type Draft = SimulationPositionEffectDraft | DropwiseCompletionDraft;
const validPosition = createValidator(SimulationPositionEffectDraftSchema, true), validComplete = createValidator(DropwiseCompletionDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function phase(env: Runtime) { return records(env).at(-1)!.payload.phase; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, candidate: Draft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const event_id = "completion_event_id" in payload ? payload.completion_event_id : randomUUID();
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id, service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function reserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env); expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: {
    stage: DropwiseStage.PostClean, completed: false, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
    pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.LiftAfter, cycle_index: 1, cycle_count: 2, pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean lift sync failure.", write_outcome: WriteOutcome.Uncertain };

describe("滴加真实两次后置清洗末次抬针与正次数完成", () => {
  it.each([false, true])("同源/独立来源=%s Accepted真实10份与两次PAR后MZ回0，Complete零发送且全日志重放", async independent => {
    const env = await setup(independent);
    try {
      await env.ping(); await env.pauseHeartbeat();
      const before = views(env), parent = dropwiseParent(before), submit = vi.spyOn(env.port, "submit"), actor = new DropwisePostCleanLiftAfterExecutor(env.options);
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent && record.payload.command.operation === NativeOperation.Parallel)).toHaveLength(2);
      expect(parent.clean_progress).toMatchObject({ stage: CleanStage.LiftAfter, cycle_index: 1, cycle_count: 2, deadline_at: null });
      expect(parent.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      const request = env.request(); expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } });
      const lifted = views(env), next = dropwiseParent(lifted);
      expect(next).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        pending_unit_id: null, clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2, deadline_at: null, pending_unit_id: null } });
      expect(lifted.task.value.inflight_unit).toBeNull(); expect(lifted.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(lifted.device.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(next.dependency_versions).toEqual(parallelPumpDependencyVersions(lifted.device, parent.dependency_versions.sources));
      expect(lifted.task.value.budgets).toEqual(before.task.value.budgets); expect(lifted.inventories).toEqual(before.inventories);
      expect(lifted.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) expect(lifted.device.value.resources[pump]).toEqual(before.device.value.resources[pump]);
      await env.ping(); await env.pauseHeartbeat(); submit.mockClear();
      const completeBefore = views(env), candidate = env.completeCandidate();
      expect(candidate.payload.operation).toBe(DropwiseLifecycleOperation.Complete);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); expect(submit).not.toHaveBeenCalled();
      const after = views(env), path = after.device.value.liquid_path;
      expect(after.task.value).toMatchObject({ status: TaskStatus.Succeeded, finished_at: new Date(env.current().now_ms).toISOString(),
        progress: { stage: DropwiseStage.Done, completed: true, clean_progress: next.clean_progress } });
      expect(after.task.value.progress).toEqual(candidate.payload.action_result.progress);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(after.device.value.resources).toEqual(completeBefore.device.value.resources);
      for (const key of ["syringe_contents", "last_source", "invalidated_by", "valve"] as const) expect(path[key]).toEqual(completeBefore.device.value.liquid_path[key]);
      expect(path.last_completed_action).toEqual({ action: ActionType.Dropwise, action_id: parent.action_id, event_id: candidate.payload.completion_event_id });
      const log = records(env), complete = log.filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === DropwiseLifecycleOperation.Complete);
      expect(complete).toHaveLength(1); expect(complete[0].event_id).toBe(candidate.payload.completion_event_id);
      expect(complete[0].payload.action_result.progress).toMatchObject({ completed: true, clean_progress: next.clean_progress, delivered_steps: "23" });
      const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it("中间循环、旧版本和父节点请求普通拒绝，旧定位/查询/来源/目标/添加抬针入口零发送", async () => {
    const env = await setup(false, false);
    try {
      await env.ping(); await env.pauseHeartbeat();
      const actor = new DropwisePostCleanLiftAfterExecutor(env.options), middle = views(env), submit = vi.spyOn(env.port, "submit");
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(() => env.completeCandidate()).toThrow(); expect(views(env)).toEqual(middle); expect(submit).not.toHaveBeenCalled();
      await env.toLift(); await env.ping(); await env.pauseHeartbeat(); submit.mockClear();
      const request = env.request(), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: dropwiseParent(before).node_id } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const old of [env.position, new DropwiseSourcePositionExecutor(env.options), new DropwiseTargetPositionExecutor(env.options), new PostCleanLiftAfterExecutor(env.options)])
        expect(await old.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes.equals(bytes)).toBe(true);
      expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it("reserve刷盘前保留原实体且零发送，发布预留后才发送MZ", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await env.ping(); await env.pauseHeartbeat();
      const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new DropwisePostCleanLiftAfterExecutor(env.options);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(env.request());
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Lift reserve sync required: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); env.files.beforeSync = null;
      env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { released.release(); await env.close(); }
  }, 90000);

  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保留此前发布值、库存和预算", async failedPhase => {
    const env = await setup();
    try {
      await env.ping(); await env.pauseHeartbeat();
      const before = views(env), submit = vi.spyOn(env.port, "submit"), actor = new DropwisePostCleanLiftAfterExecutor(env.options);
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else { reserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(env.writer.status().fault).not.toBeNull();
    } finally { await env.close(); }
  }, 90000);

  it("原recorder保存UNKNOWN事实后保留预留、未知Z和完整液路计量", async () => {
    const env = await setup();
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env);
      const actor = new DropwisePostCleanLiftAfterExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        recordObservation(evidence, correlation) { const observation = evidence.observation;
          return env.policy.recordObservation(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.MoveZ && observation.result.result_code !== TerminalCode.Rejected
            ? { ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } } : evidence, correlation); } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); reserved(env, before);
      expect(records(env).some(record => record.event_type === JournalEventType.DeviceObservation && record.payload.observation.kind === ObservationKind.Terminal
        && record.payload.observation.result.operation === NativeOperation.MoveZ && record.payload.observation.result.result_code === TerminalCode.Unknown)).toBe(true);
      env.resumeHeartbeat(); try { await env.ping(); replay(env); } finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it("关键reserve/settle/complete篡改均被私存与合法hash重放拒绝", async () => {
    const env = await setup(true), cases: { draft: Draft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await env.ping(); await env.pauseHeartbeat();
      const actor = new DropwisePostCleanLiftAfterExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = validPosition(candidate); if (!checked.valid) throw new Error("Position effect draft required.");
            await env.ping(); await env.pauseHeartbeat();
            const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
            const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
            if (next?.action !== ActionType.Dropwise || next.completed || !next.clean_progress) throw new Error("Post-clean progress required.");
            expect(forged.payload.phase === EffectCommitPhase.Reserve ? Reflect.set(next.clean_progress, "stage", CleanStage.LiftAfter)
              : Reflect.set(next.dependency_versions.resource_versions, "WATER", 999)).toBe(true);
            expect(validPosition(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
            expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true);
            cases.push({ draft: forged, current, bytes }); return env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0]; expect(result.status).toBe(Status.Succeeded);
      await env.ping(); await env.pauseHeartbeat();
      const candidate = env.completeCandidate(), forged = structuredClone(candidate); Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "used_steps", "22");
      expect(validComplete(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      cases.push({ draft: forged, current, bytes }); expect(cases).toHaveLength(3);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      env.resumeHeartbeat();
      try { for (const entry of cases) { await env.ping(); rejectReplay(env, entry.draft, entry.bytes, entry.current); } await env.ping(); replay(env); }
      finally { await env.pauseHeartbeat(); }
    } finally { await env.close(); }
  }, 90000);

  it.each([true, false])("正式恢复在持有结算=%s时中断任务并拒绝旧结算或正次数Complete", async holdSettle => {
    const env = await setup(true), captured: SimulationPositionEffectDraft[] = [];
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env), request = env.request();
      const actor = new DropwisePostCleanLiftAfterExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = validPosition(candidate);
          if (holdSettle && checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) {
            captured.push(checked.value); return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dropwise lift settlement." };
          }
          return env.writer.commit(candidate);
        },
      } });
      const result = await actor.execute(request);
      if (holdSettle) { expect(result).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); reserved(env, before); expect(captured).toHaveLength(1); }
      else expect(result.status).toBe(Status.Succeeded);
      const candidate = holdSettle ? captured[0]! : env.completeCandidate();
      env.resumeHeartbeat(); let source: SimulationJournalReplay;
      try { await env.ping(); source = replay(env); } finally { await env.pauseHeartbeat(); }
      const files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(),
        enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect(task?.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: { stage: holdSettle ? CleanStage.LiftAfter : CleanStage.Done, cycle_index: 1 } });
      if (holdSettle) { expect(device?.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); expect(device?.value.unresolved_effects).toContain(request.execution_identity.operation_id); }
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task);
      expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes.equals(bytes)).toBe(true);
    } finally { await env.close(); }
  }, 90000);
});
