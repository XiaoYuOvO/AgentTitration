import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { WaterPumpErrorCode } from "../../src/application/actions/water-pump-context.js";
import { DropwiseDriver } from "../../src/application/tasks/dropwise-driver.js";
import { DropwiseExecutionCode as Code, DropwiseExecutionStatus as Status } from "../../src/application/tasks/dropwise-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseDriverRuntime as setup } from "../fixtures/dropwise-driver.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function taskRecords(env: Runtime) { return records(env).filter(record => record.correlation.task_id === env.input.task.entity_id); }
function intents(env: Runtime) { return taskRecords(env).filter(record => record.event_type === JournalEventType.SendIntent); }
function lifecycle(env: Runtime, operation: DropwiseLifecycleOperation) {
  return taskRecords(env).filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === operation);
}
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
    expect(++waits).toBeLessThanOrEqual(9); env.setNow(Date.parse(result.deadline_at)); result = await execute(env, actor);
  }
  return result;
}
function pumpSteps(env: Runtime) {
  return intents(env).filter(record => record.payload.command.operation === NativeOperation.PumpMove).map(record => record.payload.command.params.delta_steps as number);
}
function assertPortions(env: Runtime) {
  const pumped = taskRecords(env).filter(record => record.event_type === JournalEventType.EffectCommitted
    && record.payload.operation === SimulationEffectOperation.Pump && record.payload.phase === EffectCommitPhase.Settle)
    .map(record => record.payload.changes[0].replacement.value.progress);
  const indices = [...new Set(pumped.map(progress => progress.portion_index))];
  expect(indices).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(indices.map(index => pumped.filter(progress => progress.portion_index === index)
    .reduce((sum, progress) => sum + Number(progress.transfer_progress.confirmed_steps), 0))).toEqual([2, 2, 2, 3, 2, 2, 3, 2, 2, 3]);
  expect(pumpSteps(env).filter(steps => steps < 0).reduce((sum, steps) => sum - steps, 0)).toBe(23);
}
function assertCompleted(env: Runtime, receipt: { event_id: string }, following_wait = false, remainder = false) {
  const after = views(env), last = lifecycle(env, DropwiseLifecycleOperation.Complete).at(-1);
  expect(after.task.value).toMatchObject({ status: following_wait ? TaskStatus.Running : TaskStatus.Succeeded,
    action_index: following_wait ? 1 : 0, inflight_unit: null, budgets: [{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }] });
  if (following_wait) expect(after.task.value).toMatchObject({ progress: null, finished_at: null });
  else expect(after.task.value).toMatchObject({ finished_at: new Date(env.options.now()).toISOString(), progress: {
    stage: DropwiseStage.Done, completed: true, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", total_steps: "23" } });
  expect(last.payload.action_result).toMatchObject({ progress: { action: ActionType.Dropwise, action_index: 0, completed: true,
    stage: DropwiseStage.Done, portion_index: 9, portion_delivered_steps: "3", delivered_steps: "23" }, evidence_ids: [receipt.event_id] });
  expect(last.event_id).toBe(receipt.event_id); expect(last.payload.completion_event_id).toBe(receipt.event_id);
  expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: 0 });
  expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
    value: { volume_nl: remainder ? { numerator: "1", denominator: "2" } : { numerator: "0", denominator: "1" } } });
  expect(after.device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Dropwise,
    action_id: env.request.identity.action_id, event_id: receipt.event_id });
  expect(env.options.now()).toBe(env.current().now_ms);
  expect(env.actor.status()).toMatchObject({ active: false, blocked: false, stage: DropwiseStage.Done, deadline_at: null });
  assertPortions(env); replay(env);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected dropwise driver failure.", write_outcome: WriteOutcome.Uncertain };

async function waiting() {
  const env = await setup();
  try {
    const result = await execute(env);
    expect(result.status).toBe(Status.Waiting);
    if (result.status !== Status.Waiting) throw new Error(JSON.stringify(result));
    expect(parent(env.current())).toMatchObject({ node_id: env.request.identity.node_id, stage: DropwiseStage.Dispense,
      portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2", deadline_at: result.deadline_at,
      transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null } });
    return { env, result, deadline: Date.parse(result.deadline_at) };
  } catch (error) { await env.close(); throw error; }
}

describe("零清洗完整滴加父驱动", () => {
  it.each([false, true])("Accepted直接复用575.5nl，真实排完10份并交接后续Wait=%s", async following_wait => {
    const env = await setup({ following_wait });
    try {
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Accepted, progress: null });
      const started = env.options.now(), result = await finish(env); await env.pauseHeartbeat();
      expect(env.options.now()).toBe(started + 9 * env.current().task.value.snapshot.actions.dropwise_interval_ms);
      expect(result.status).toBe(Status.Succeeded); if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      expect(result.task).toEqual(env.current().task); expect(env.inventories()).toEqual(env.initial_inventories);
      expect(pumpSteps(env).every(steps => steps < 0)).toBe(true); expect(pumpSteps(env)).toHaveLength(10);
      expect(lifecycle(env, DropwiseLifecycleOperation.PrepareIntake)).toHaveLength(0);
      assertCompleted(env, result.receipt, following_wait, true);
      const before = views(env); Reflect.set(result.task.value, "task_version", 0); expect(views(env)).toEqual(before);
    } finally { await env.close(); }
  }, 120000);

  it("Accepted空内容经真实IntakeDriver一次补23步，再排575nl并精确扣库存", async () => {
    const env = await setup({ empty: true });
    try {
      const result = await finish(env); await env.pauseHeartbeat();
      expect(result.status).toBe(Status.Succeeded); if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      expect(pumpSteps(env).filter(steps => steps > 0)).toEqual([23]);
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9999425", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      for (const before of env.initial_inventories.filter(entry => entry.entity_id !== fixtureId(41))) expect(env.writer.readInventory(before.entity_id)).toEqual(before);
      expect(env.current().task.value.progress?.dependency_versions.sources).toHaveLength(1);
      assertCompleted(env, result.receipt);
    } finally { await env.close(); }
  }, 120000);

  it("固定容量75nl且初始空，真实多批并在同一份中途补取，保持0..9逻辑份和总23步", async () => {
    const env = await setup({ empty: true, capacity_nl: "75" });
    try {
      expect(env.current().task.value.snapshot.actions.syringe_capacity_nl).toBe("75");
      const result = await finish(env); await env.pauseHeartbeat();
      expect(result.status).toBe(Status.Succeeded); if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      expect(pumpSteps(env).filter(steps => steps > 0)).toEqual([3, 3, 3, 3, 3, 3, 3, 2]);
      expect(pumpSteps(env).every(steps => Math.abs(steps) <= 3)).toBe(true);
      const partial = lifecycle(env, DropwiseLifecycleOperation.FinishBatch).map(record => record.payload.changes[0].replacement.value.progress)
        .filter(progress => progress.stage === DropwiseStage.Source && Number(progress.portion_delivered_steps) > 0);
      expect(partial.length).toBeGreaterThan(0);
      for (const progress of partial) { expect(Number(progress.portion_delivered_steps)).toBeLessThan(Number(progress.portion_steps)); expect(progress.deadline_at).toBeNull(); }
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9999425", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      assertCompleted(env, result.receipt);
    } finally { await env.close(); }
  }, 180000);

  it("Waiting重复deadline-1零日志零submit，错误父身份及旧版本保留会话，同实例沿原期限续接", async () => {
    const { env, result, deadline } = await waiting();
    try {
      await env.pauseHeartbeat(); env.setNow(deadline - 1);
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), commit = vi.spyOn(env.writer, "commit"), request = env.currentRequest();
      expect(env.actor.status()).toMatchObject({ active: false, blocked: false, stage: DropwiseStage.Dispense, deadline_at: result.deadline_at });
      for (let index = 0; index < 2; index++) expect(await env.actor.execute(request)).toMatchObject({ status: Status.Waiting, task: before.task, deadline_at: result.deadline_at, remaining_ms: 1 });
      for (const invalid of [{ ...request, expected_task_version: request.expected_task_version - 1 },
        { ...request, identity: { ...request.identity, node_id: parent(env.current()).transfer_progress!.node_id } }])
        expect(await env.actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.actor.execute(request)).toMatchObject({ status: Status.Waiting, deadline_at: result.deadline_at, remaining_ms: 1 });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
      env.setNow(deadline); env.resumeHeartbeat();
      const next = await execute(env); expect(next.status).toBe(Status.Waiting);
      if (next.status !== Status.Waiting) throw new Error(JSON.stringify(next));
      expect(parent(env.current())).toMatchObject({ node_id: request.identity.node_id, portion_index: 2, delivered_steps: "4" });
      expect(next.deadline_at).toBe(new Date(deadline + env.current().task.value.snapshot.actions.dropwise_interval_ms).toISOString());
      expect((await finish(env)).status).toBe(Status.Succeeded); await env.pauseHeartbeat(); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("新实例从当前Dispense/Pump接管原Waiting，提前只读并在原deadline续接", async () => {
    const { env, result, deadline } = await waiting();
    try {
      await env.pauseHeartbeat(); env.setNow(deadline - 1);
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), actor = new DropwiseDriver(env.options);
      expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, task: before.task, deadline_at: result.deadline_at, remaining_ms: 1 });
      expect(actor.status()).toMatchObject({ active: false, blocked: false, stage: DropwiseStage.Dispense, deadline_at: result.deadline_at });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      env.setNow(deadline); env.resumeHeartbeat();
      expect((await finish(env, actor)).status).toBe(Status.Succeeded); await env.pauseHeartbeat(); assertPortions(env); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it.each([false, true])("首次检查保存Paused及原权限，Unknown锁定=%s且通信代次仍有效", async locked => {
    const env = await setup(locked ? { unknown_contents: true } : { other_source: true });
    try {
      await env.pauseHeartbeat(); const before = views(env), generation = env.port.snapshot().communication_generation, submit = vi.spyOn(env.port, "submit");
      expect(generation).toBeTruthy(); const result = await env.actor.execute(env.currentRequest());
      expect(result.status).toBe(Status.Paused); if (result.status !== Status.Paused) throw new Error(JSON.stringify(result));
      expect(result.task).toEqual(env.current().task);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Paused, progress: { stage: DropwiseStage.Inspect },
        pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.PreconditionFailed } });
      expect(env.current().device).toEqual(before.device); expect(env.inventories()).toEqual(before.inventories);
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); expect(submit).not.toHaveBeenCalled();
      expect(env.port.snapshot().communication_generation).toBe(generation);
      expect(env.current().task.value.pause?.allowed_operations).toEqual(locked
        ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel]);
      expect(env.policy.authorization().mode).toBe(SendAuthorizationMode.Normal);
      expect(env.actor.status()).toMatchObject({ active: false, blocked: false });
      expect(taskRecords(env).some(record => record.event_id === result.receipt.event_id)).toBe(true); replay(env);
    } finally { await env.close(); }
  }, 60000);

  it("正清洗、旧版本和错误动作下标及父身份均在首次发布前Rejected", async () => {
    for (const post_count of [0, 1]) {
      const env = await setup({ post_count });
      try {
        await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), request = env.currentRequest();
        const candidates = post_count > 0 ? [request] : [{ ...request, expected_task_version: request.expected_task_version + 1 },
          { ...request, identity: { ...request.identity, node_id: "bad" } },
          { ...request, identity: { ...request.identity, action_id: randomUUID() } },
          { ...request, identity: { ...request.identity, action_index: 1 } }];
        for (const candidate of candidates) expect(await env.actor.execute(candidate)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(env.actor.status()).toMatchObject({ active: false, blocked: false }); expect(views(env)).toEqual(before);
        expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      } finally { await env.close(); }
    }
  }, 60000);

  it("检查sync前保留Accepted旧值、拒绝busy并隔离请求与快照，首调用在第二份Pump返回Waiting", async () => {
    const env = await setup(), entered = gate(), released = gate();
    let pending: ReturnType<DropwiseDriver["execute"]> | null = null;
    try {
      await env.pauseHeartbeat(); const before = views(env), request = env.currentRequest(), request_id = request.correlation.request_id,
        hash = env.options.snapshot_refs.config_hash, submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const executing = env.actor.execute(request); pending = executing;
      await Promise.race([entered.promise, executing.then(result => { throw new Error(`Sync gate unavailable: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(env.actor.status()).toMatchObject({ active: true, blocked: false });
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(request.identity, "node_id", randomUUID()); Reflect.set(request.correlation, "request_id", randomUUID());
      Reflect.set(env.options.snapshot_refs, "config_hash", "b".repeat(64)); env.files.beforeSync = null; released.release(); env.resumeHeartbeat();
      const result = await executing; expect(result.status).toBe(Status.Waiting);
      expect(parent(env.current())).toMatchObject({ node_id: env.request.identity.node_id, stage: DropwiseStage.Dispense, portion_index: 1,
        delivered_steps: "2", transfer_progress: { stage: TransferStage.Pump } });
      expect(intents(env).length).toBeGreaterThan(0);
      expect(intents(env).every(record => record.payload.snapshot_refs.config_hash === hash && record.correlation.request_id === request_id)).toBe(true);
      expect((await finish(env)).status).toBe(Status.Succeeded); await env.pauseHeartbeat(); replay(env);
    } finally { released.release(); try { await pending; } finally { env.files.beforeSync = null; await env.close(); } }
  }, 120000);

  it("首次生命周期sync失败保持旧实体，零发送并保留LifecycleNotDurable首错", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), submit = vi.spyOn(env.port, "submit"); env.files.syncFault = fault;
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.LifecycleNotDurable });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(intents(env)).toHaveLength(0);
      expect(env.actor.status()).toMatchObject({ active: false, blocked: true, code: Code.LifecycleNotDurable });
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(env.actor.status().code).toBe(Code.LifecycleNotDurable);
    } finally { await env.close(); }
  }, 60000);

  it("UNKNOWN来源吸液保留575nl库存预留，保留原错误并阻止目标排液和抬针", async () => {
    const env = await setup({ empty: true });
    try {
      const actor = new DropwiseDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove && observation.result.result_code === TerminalCode.Ok)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result,
            result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation);
      } } });
      expect(await finish(env, actor)).toMatchObject({ status: Status.Blocked, code: WaterPumpErrorCode.InvalidFact }); await env.pauseHeartbeat();
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, budgets: [{ used_steps: "0", reserved_steps: "0" }],
        progress: { stage: DropwiseStage.Aspirate, delivered_steps: "0", pending_unit_id: expect.any(String), transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } } });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "10000000", denominator: "1" }, reserved: { numerator: "575", denominator: "1" } });
      expect(pumpSteps(env)).toEqual([23]); expect(intents(env).at(-1).payload.command.operation).toBe(NativeOperation.PumpMove);
      expect(lifecycle(env, DropwiseLifecycleOperation.PrepareTarget)).toHaveLength(0);
      expect(actor.status()).toMatchObject({ active: false, blocked: true, code: WaterPumpErrorCode.InvalidFact }); replay(env);
    } finally { await env.close(); }
  }, 60000);

  it.each([Code.StorageEpochChanged, Code.CommunicationGenerationChanged])("Waiting跨%s保留原期限与实体，零日志零发送并阻塞", async code => {
    const { env, result, deadline } = await waiting();
    try {
      await env.pauseHeartbeat(); env.setNow(deadline);
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      if (code === Code.StorageEpochChanged) {
        const authorization = env.policy.authorization(); vi.spyOn(env.policy, "authorization").mockReturnValue({ ...authorization, storage_epoch: authorization.storage_epoch + 1 });
      } else {
        const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() });
      }
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code });
      expect(env.actor.status()).toMatchObject({ active: false, blocked: true, code, stage: DropwiseStage.Dispense, deadline_at: null });
      expect(parent(env.current()).deadline_at).toBe(result.deadline_at);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      expect(await env.actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);
});
