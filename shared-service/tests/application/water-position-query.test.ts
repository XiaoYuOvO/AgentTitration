import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { ObservationKind, SavedObservationStatus, WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { TaskPositionRefreshDraftSchema } from "../../../contracts/src/task-position-refresh.js";
import type { TaskPositionRefreshDraft } from "../../../contracts/src/task-position-refresh.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPositionQueryContext } from "../../src/application/tasks/transfer/water-position-query.js";
import type { SavedPositionObservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import { WaterPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

type Runtime = Awaited<ReturnType<typeof waterPositionRuntime>>;
const validate = createValidator(TaskPositionRefreshDraftSchema);
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function last(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!); }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task);
  expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
  expect(env.input.inventories.map(inventory => source.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
}
async function capture(env: Runtime): Promise<TaskPositionRefreshDraft> {
  let captured: TaskPositionRefreshDraft | null = null;
  const executor = new WaterPositionQueryExecutor({ ...env.options, store: {
    readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
    async commit(draft) { const checked = validate(draft); if (!checked.valid) throw new Error("Refresh candidate unavailable."); captured = checked.value;
      return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message: "Capture only." }; },
  } });
  expect(await executor.execute(env.queryRequest())).toMatchObject({ status: Status.Blocked, code: Code.RefreshNotDurable });
  if (!captured) throw new Error("Refresh not captured."); return captured;
}
async function flow(env: Runtime) {
  await env.motion(); expect(WaterPositionQueryContext.create(env.current()).resource).toBe(DeviceResource.Platform);
  expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
  expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Move }, dependency_versions: positionDependencyVersions(env.current().device) });
  await env.motion(); expect(WaterPositionQueryContext.create(env.current()).resource).toBe(DeviceResource.Z);
  expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
  await env.motion(); expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Valve }, delivered_steps: "0" });
  expect(env.current().task.value.budgets).toEqual(env.input.task.value.budgets);
  expect(env.current().device.value.liquid_path).toEqual(env.input.device.value.liquid_path); replay(env);
}
describe("定位后的任务所属查询", () => {
  it("完整原生AT1路径连续抬针、平台查询、平移、Z查询及下针，并完整重放", async () => {
    const env = await waterPositionRuntime(); try { await flow(env); } finally { await env.port.close(); }
  }, 30000);
  it("刷新同步前查询仍见旧两实体，成功后同时发布", async () => {
    const env = await waterPositionRuntime(), entered = gate(), released = gate();
    try {
      await env.motion(); const before = env.current();
      env.files.beforeSync = async () => { if (last(env).event_type === JournalEventType.TaskPositionRefreshed) { entered.release(); await released.promise; } };
      const pending = env.query.execute(env.queryRequest());
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Refresh did not reach synchronization."); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(env.current().task.version).toBe(before.task.version + 1); expect(env.current().device.version).toBe(before.device.version + 1);
    } finally { released.release(); await env.port.close(); }
  });
  it("错误原提交和篡改替换不写入，真实候选刷盘及同内容重试有效", async () => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); const draft = await capture(env), before = env.current(), bytes = Buffer.from(env.files.bytes);
      const invalid = [{ ...draft, payload: { ...draft.payload, position_commit_id: fixtureId(1999) } },
        { ...draft, payload: { ...draft.payload, position_operation_id: fixtureId(1999) } },
        { ...draft, changes: [{ ...draft.changes[0], replacement: { ...draft.changes[0].replacement, value: { ...draft.changes[0].replacement.value, action_index: 1 } } }, draft.changes[1]] }];
      for (const candidate of invalid) expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(env.files.bytes).toEqual(bytes);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); replay(env);
    } finally { await env.port.close(); }
  });
  it("早于原定位结算的旧查询事实不能刷新当前依赖", async () => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); const draft = await capture(env);
      const lines = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      const anchor = lines.find(record => record.payload.commit_id === draft.payload.position_commit_id);
      const intent = lines.find(record => record.event_type === JournalEventType.SendIntent && record.correlation.operation_id === draft.correlation.operation_id);
      const registration = lines.find(record => record.event_type === JournalEventType.ProtocolRegistered && record.correlation.operation_id === draft.correlation.operation_id);
      const observation = lines.find(record => record.event_id === draft.input_event_ids[0]);
      const replayed = new SimulationJournalReplay(2);
      let previous = { record_seq: 0, record_hash: "0".repeat(64) };
      const ordered = lines.filter(record => record !== intent && record !== registration && record !== observation);
      ordered.splice(ordered.indexOf(anchor), 0, intent, registration, observation);
      for (const record of ordered) {
        const rebuilt = env.codec.encode({ event_type: record.event_type, correlation: record.correlation, payload: record.payload }, {
          event_id: record.event_id, service_instance_id: record.service_instance_id, segment_id: record.segment_id,
          recorded_at: record.recorded_at, record_seq: previous.record_seq + 1, prev_record_hash: previous.record_hash });
        const receipt = replayed.consumeLine(rebuilt.bytes, env.segment); previous = receipt;
      }
      expect(() => {
        const rebuilt = env.codec.encode({ event_type: draft.event_type, correlation: draft.correlation, payload: { ...draft.payload, commit_id: draft.commit_id,
          changes: draft.changes, input_event_ids: draft.input_event_ids, settlement_keys: [] } }, {
          event_id: randomUUID(), service_instance_id: draft.payload.service_instance_id, segment_id: env.segment,
          recorded_at: new Date(env.options.now()).toISOString(), record_seq: previous.record_seq + 1, prev_record_hash: previous.record_hash });
        replayed.consumeLine(rebuilt.bytes, env.segment);
      }).toThrow();
      expect(replayed.readTask(env.input.task.entity_id)).toEqual(env.current().task);
    } finally { await env.port.close(); }
  });
  it("刷新同步失败保留原定位成功状态并阻塞后续查询", async () => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); const before = env.current();
      env.files.beforeSync = async () => { if (last(env).event_type === JournalEventType.TaskPositionRefreshed) env.files.syncFault = {
        operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected refresh failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Blocked, code: Code.RefreshNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("观测保存后通信代次变化，保留原状态且关闭后续查询", async () => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); const before = env.current(); let changed = false;
      const executor = new WaterPositionQueryExecutor({ ...env.options, device: { ...env.port, submit: env.port.submit.bind(env.port),
        withdraw: env.port.withdraw.bind(env.port), synchronize: env.port.synchronize.bind(env.port), close: env.port.close.bind(env.port), observe: env.port.observe.bind(env.port),
        snapshot: () => ({ ...env.port.snapshot(), communication_generation: changed ? fixtureId(1999) : env.port.snapshot().communication_generation }) }, recorder: {
        recordRegistered: env.policy.recordRegistered.bind(env.policy), async recordObservation(...args) { const saved = await env.policy.recordObservation(...args); changed = true; return saved; },
      } });
      expect(await executor.execute(env.queryRequest())).toMatchObject({ status: Status.Blocked, code: Code.CommunicationGenerationChanged });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
    } finally { await env.port.close(); }
  });
  it("登记同步失败后原终态仍进入故障缓冲", async () => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); const before = env.current(), executor = new WaterPositionQueryExecutor({ ...env.options, recorder: {
        recordRegistered(...args) { env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
          message: "Injected registration failure.", write_outcome: WriteOutcome.Uncertain }; return env.policy.recordRegistered(...args); },
        recordObservation: env.policy.recordObservation.bind(env.policy),
      } });
      expect(await executor.execute(env.queryRequest())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation
        && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
    } finally { await env.port.close(); }
  });
  it.each([true, false])("Z原终态缺失或载荷不同均由写入器及重放拒绝（缺失=%s）", async missing => {
    const env = await waterPositionRuntime();
    try {
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const before = env.current(), context = WaterPositionQueryContext.create(before), request = env.queryRequest();
      const captured: { saved: SavedPositionObservation | null } = { saved: null };
      const executor = new WaterPositionQueryExecutor({ ...env.options, recorder: {
        recordRegistered: env.policy.recordRegistered.bind(env.policy), async recordObservation(evidence, correlation) {
          if (missing && evidence.observation.kind === ObservationKind.Terminal) return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message: "Injected missing terminal." };
          const observation = evidence.observation;
          const altered = !missing && observation.kind === ObservationKind.ResourceState ? { ...evidence, observation: { ...observation,
            state: { ...observation.state, estimated_steps: (observation.state.estimated_steps ?? 0) + 1 } } } : evidence;
          const saved = await env.policy.recordObservation(altered, correlation);
          if (saved.status === SavedObservationStatus.Saved && observation.kind === ObservationKind.ResourceState) captured.saved = saved;
          return saved;
        },
      } });
      expect((await executor.execute(request)).status).toBe(Status.Blocked);
      if (!captured.saved) throw new Error("Z resource fact unavailable.");
      const draft = context.prepare(captured.saved, request, request.correlation), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      const source = new SimulationJournalReplay(2);
      let previous = { record_seq: 0, record_hash: "0".repeat(64) };
      for (const line of bytes.toString("utf8").trimEnd().split("\n")) previous = source.consumeLine(Buffer.from(`${line}\n`), env.segment);
      const record = env.codec.encode({ event_type: draft.event_type, correlation: draft.correlation, payload: { ...draft.payload, commit_id: draft.commit_id,
        changes: draft.changes, input_event_ids: draft.input_event_ids, settlement_keys: [] } }, { event_id: randomUUID(), service_instance_id: draft.payload.service_instance_id,
        segment_id: env.segment, recorded_at: new Date(env.options.now()).toISOString(), record_seq: previous.record_seq + 1, prev_record_hash: previous.record_hash });
      expect(() => source.consumeLine(record.bytes, env.segment)).toThrow(); expect(source.readTask(before.task.entity_id)).toEqual(before.task);
      expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
    } finally { await env.port.close(); }
  }, 30000);
  it("独立模拟Pico Worker完成连续定位与查询，原始日志重放一致", async () => {
    const env = await waterPositionRuntime(true); try { await flow(env); } finally { await env.port.close(); }
  }, 30000);
});
