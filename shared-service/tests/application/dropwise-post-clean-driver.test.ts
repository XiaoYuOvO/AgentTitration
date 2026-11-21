import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { DeliveredPostCleanDriver } from "../../src/application/tasks/cleaning/clean-drivers.js";
import { DeliveredPostCleanDriverCode as Code, DeliveredPostCleanDriverStatus as Status } from "../../src/application/tasks/cleaning/delivered-post-clean-driver-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwisePostCleanDriverRuntime as setup } from "../fixtures/dropwise-post-clean-driver.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
async function execute(env: Runtime, actor = env.actor) { await env.ping(); return actor.execute(env.currentRequest()); }
async function finish(env: Runtime, actor = env.actor) {
  let result = await execute(env, actor), waits = 0;
  while (result.status === Status.Waiting) {
    expect(++waits).toBeLessThanOrEqual(2); env.setNow(Date.parse(result.deadline_at)); result = await execute(env, actor);
  }
  return result;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise post-clean cycle failure.", write_outcome: WriteOutcome.Uncertain };

describe("滴加后置清洗连续子驱动", () => {
  it("真实10份后串联2循环，原Settle提前1ms零副作用，新实例接管至Done再由caller完成", async () => {
    const env = await setup(true); let actor = env.actor;
    try {
      expect(env.portions).toHaveLength(10); expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      const before = views(env), start = records(env).length, clean_id = before.task.value.snapshot.bindings.syringe_clean,
        water_id = before.task.value.snapshot.bindings.water_pump, child_id = parent(before).clean_progress!.node_id;
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: { stage: CleanStage.Inspect, cycle_count: 2 } });
      env.resumeHeartbeat(); let result = await execute(env, actor), waits = 0;
      while (result.status === Status.Waiting) {
        expect(++waits).toBeLessThanOrEqual(2);
        expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.PostClean, completed: false,
          clean_progress: { node_id: child_id, stage: CleanStage.Settle, cycle_index: waits - 1, deadline_at: result.deadline_at, pending_unit_id: null } });
        expect(actor.status()).toMatchObject({ active: false, blocked: false, stage: CleanStage.Settle, deadline_at: result.deadline_at });
        await env.ping(); await env.pauseHeartbeat(); env.setNow(Date.parse(result.deadline_at) - 1);
        const waiting = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), commit = vi.spyOn(env.writer, "commit");
        for (let index = 0; index < 2; index++) expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting,
          task: waiting.task, deadline_at: result.deadline_at, remaining_ms: 1 });
        if (waits === 1) actor = new DeliveredPostCleanDriver(env.options);
        expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, deadline_at: result.deadline_at, remaining_ms: 1 });
        expect(views(env)).toEqual(waiting); expect(env.files.bytes.equals(bytes)).toBe(true);
        expect(submit).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); submit.mockRestore(); commit.mockRestore();
        env.setNow(Date.parse(result.deadline_at)); env.resumeHeartbeat(); result = await execute(env, actor);
      }
      expect(waits).toBe(2); expect(result.status).toBe(Status.Succeeded);
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      await env.ping(); await env.pauseHeartbeat(); const after = views(env), log = records(env).slice(start);
      expect(result.task).toEqual(after.task); expect(result.position_anchor).toMatchObject({ position_operation_id: expect.any(String), position_commit_id: expect.any(String) });
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress: { stage: DropwiseStage.PostClean, completed: false,
        delivered_steps: "23", pending_unit_id: null, clean_progress: { node_id: child_id, stage: CleanStage.Done, cycle_index: 1, cycle_count: 2, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(parent(after).dependency_versions.sources.map(source => source.source_id).sort()).toEqual([clean_id, water_id].sort());
      for (const source of parent(after).dependency_versions.sources) expect(source.inventory_version).toBe(env.writer.readInventory(source.inventory_id)?.version);
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(200000);
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      for (const [id, remaining] of [[clean_id, "90000000"], [water_id, "96500000"]])
        expect(env.writer.readInventory(id!)?.value).toMatchObject({ remaining: { numerator: remaining, denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      const intents = log.filter(record => record.event_type === JournalEventType.SendIntent), operations = intents.map(record => record.payload.command.operation);
      expect(operations.filter(operation => operation === NativeOperation.MoveXy)).toHaveLength(1);
      expect(operations.filter(operation => operation === NativeOperation.MoveZ)).toHaveLength(2);
      expect(operations.filter(operation => operation === NativeOperation.PumpMove)).toHaveLength(2);
      expect(operations.filter(operation => operation === NativeOperation.Parallel)).toHaveLength(2);
      const anchor = result.position_anchor, lift = intents.filter(record => record.payload.command.operation === NativeOperation.MoveZ).at(-1);
      expect(lift.payload.operation_id).toBe(anchor.position_operation_id);
      expect(log.some(record => record.payload.commit_id === anchor.position_commit_id && record.correlation.operation_id === anchor.position_operation_id)).toBe(true);
      for (const par of intents.filter(record => record.payload.command.operation === NativeOperation.Parallel)) {
        expect(par.payload.command.params.members.map((member: { params: { delta_steps: number } }) => member.params.delta_steps)).toEqual([-200000, 100000]);
        const facts = log.filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === par.payload.operation_id);
        expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      }
      const cycle = log.filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === DropwiseLifecycleOperation.ContinuePostClean);
      expect(cycle).toHaveLength(1); expect(cycle[0].payload.changes).toHaveLength(1);
      expect(cycle[0].payload.changes[0].replacement.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 1 },
        dependency_versions: { sources: [{ source_id: clean_id }] } });
      expect(cycle[0].payload.changes[0].replacement.value.progress.dependency_versions.sources).toHaveLength(1);
      expect(cycle[0].payload.changes[0].replacement.value.progress.dependency_versions.sources[0].inventory_version).toBe(cycle[0].payload.expected_inventory_version);
      expect(log.some(record => record.payload.operation === DropwiseLifecycleOperation.Complete)).toBe(false); replay(env);
      const submit = vi.spyOn(env.port, "submit"), candidate = env.completeCandidate();
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); expect(submit).not.toHaveBeenCalled();
      expect(env.current().task.value.status).toBe(TaskStatus.Succeeded); expect(env.current().device.value.resources).toEqual(after.device.value.resources); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("初始错误身份普通拒绝，刷盘前旧值、busy与请求/快照隔离共用同一条执行路径", async () => {
    const env = await setup(), entered = gate(), released = gate(); let pending: ReturnType<DeliveredPostCleanDriver["execute"]> | null = null;
    try {
      await env.ping(); await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), request = env.currentRequest(), original = structuredClone(request),
        hash = env.options.snapshot_refs.config_hash, submit = vi.spyOn(env.port, "submit");
      for (const invalid of [{ ...request, expected_task_version: request.expected_task_version - 1 },
        { ...request, identity: { ...request.identity, node_id: parent(before).node_id } },
        { ...request, identity: { ...request.identity, action_id: randomUUID() } }])
        expect(await env.actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.files.bytes.equals(bytes)).toBe(true); expect(env.actor.status().blocked).toBe(false);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const executing = env.actor.execute(request); pending = executing;
      await Promise.race([entered.promise, executing.then(result => { throw new Error(`Sync gate unavailable: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.actor.execute(original)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(request.identity, "node_id", randomUUID()); Reflect.set(request.correlation, "request_id", randomUUID());
      Reflect.set(env.options.snapshot_refs, "config_hash", "b".repeat(64)); env.files.beforeSync = null; released.release(); env.resumeHeartbeat();
      expect((await executing).status).toBe(Status.Waiting); await env.ping(); await env.pauseHeartbeat();
      const intents = records(env).filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.request_id === original.correlation.request_id);
      expect(intents.length).toBeGreaterThan(0); expect(intents.every(record => record.payload.snapshot_refs.config_hash === hash)).toBe(true); replay(env);
    } finally { released.release(); try { await pending; } finally { env.files.beforeSync = null; await env.close(); } }
  }, 120000);

  it("非末次循环提交失败保留已结算实体并阻断后续取液、抬针与父完成", async () => {
    const env = await setup(true); let injected = false;
    try {
      env.files.beforeSync = async () => { const last = records(env).at(-1);
        if (last?.event_type === JournalEventType.DropwiseLifecycleCommitted && last.payload.operation === DropwiseLifecycleOperation.ContinuePostClean) {
          injected = true; env.files.syncFault = fault;
        } };
      env.resumeHeartbeat(); expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: Code.CycleNotDurable }); await env.pauseHeartbeat();
      expect(injected).toBe(true); expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.PostClean, completed: false,
        delivered_steps: "23", pending_unit_id: null, clean_progress: { stage: CleanStage.PostLift, cycle_index: 0, pending_unit_id: null } });
      expect(env.current().task.value.inflight_unit).toBeNull(); expect(() => env.completeCandidate()).toThrow();
      const log = records(env), pars = log.filter(record => record.event_type === JournalEventType.SendIntent && record.payload.command.operation === NativeOperation.Parallel);
      expect(pars).toHaveLength(1);
      expect(log.filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.task_id === env.input.task.entity_id).at(-1).payload.command.operation).toBe(NativeOperation.Parallel);
      expect(env.writer.readInventory(env.current().task.value.snapshot.bindings.water_pump)?.value).toMatchObject({ remaining: { numerator: "98250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(env.actor.status().code).toBe(Code.CycleNotDurable); expect(views(env)).toEqual(before); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
    } finally { env.files.beforeSync = null; await env.close(); }
  }, 120000);

  it.each([Code.StorageEpochChanged, Code.CommunicationGenerationChanged])("原Settle跨%s保持实体与期限，有限原码阻塞且零发送", async code => {
    const env = await setup();
    try {
      env.resumeHeartbeat(); const waiting = await execute(env); expect(waiting.status).toBe(Status.Waiting);
      if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting));
      await env.ping(); await env.pauseHeartbeat(); env.setNow(Date.parse(waiting.deadline_at));
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      if (code === Code.StorageEpochChanged) { const authorization = env.policy.authorization();
        vi.spyOn(env.policy, "authorization").mockReturnValue({ ...authorization, storage_epoch: authorization.storage_epoch + 1 });
      } else { const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() }); }
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code });
      expect(env.actor.status()).toMatchObject({ active: false, blocked: true, code, stage: CleanStage.Settle, deadline_at: null });
      expect(parent(env.current()).clean_progress?.deadline_at).toBe(waiting.deadline_at);
      expect(views(env)).toEqual(before); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 120000);
});
