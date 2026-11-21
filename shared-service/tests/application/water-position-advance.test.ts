import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationPositionAdvanceDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { WaterPositionQueryRequest } from "../../src/application/tasks/primitives/position-executors.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { TaskPositionRefreshDraftSchema } from "../../../contracts/src/task-position-refresh.js";
import type { TaskPositionRefreshDraft } from "../../../contracts/src/task-position-refresh.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { WaterPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { prepareWaterPositionAdvance } from "../../src/application/tasks/transfer/water-position-advance.js";
import { WaterPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { SendAuthorizationMode, SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DevicePort } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionContext, waterPositionBinding as binding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

const segment = fixtureId(1800);
function zeroContext(stage: TransferStage) {
  const input = createWaterPositionContext(stage), definition = ValidatedTaskDefinition.create(input.task);
  if (!definition) throw new Error("Fixture definition unavailable.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
  const at = (axis: typeof input.device.value.resources.Z, position: number) => {
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
    return { ...axis, resource_version: null, position: { ...axis.position, value: position } };
  };
  return { ...input, device: { ...input.device, value: { ...input.device.value, platform_version: null, resources: { ...input.device.value.resources,
    X: at(input.device.value.resources.X, stage === TransferStage.Move ? target.x_steps : 10),
    Y: at(input.device.value.resources.Y, stage === TransferStage.Move ? target.y_steps : -20),
    Z: at(input.device.value.resources.Z, stage === TransferStage.Lower ? target.z_steps : 0) } } } };
}
async function setup(input: ActionContext = zeroContext(TransferStage.Lift)) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const context = await seedWaterPosition(writer, input), submit = vi.fn(() => { throw new Error("Unexpected device submission."); });
  const device: DevicePort = { submit, snapshot: () => ({ communication_generation: binding.communication_generation, system: null }),
    observe: () => () => {}, withdraw: () => WithdrawStatus.NotFound, synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }), close: async () => {} };
  const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex"), snapshot = context.task.value.snapshot;
  const executor = new WaterPositionExecutor({ store: writer, device, recorder: {
    recordRegistered: async () => { throw new Error("Unexpected registration."); }, recordObservation: async () => { throw new Error("Unexpected observation."); },
  }, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: writer.status().storage_epoch }), service_instance_id: binding.service_instance_id,
    device_id: context.device.entity_id, snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) }, now: () => 1500 });
  return { files, codec, writer, context, executor, submit };
}
function request(task: ReturnType<typeof zeroContext>["task"]) {
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) },
    commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} };
}
function replay(files: MemoryJournalFiles) {
  const source = new SimulationJournalReplay(2);
  for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function captureQuery(env: Awaited<ReturnType<typeof waterPositionRuntime>>, input: WaterPositionQueryRequest): Promise<TaskPositionRefreshDraft> {
  const captured: { draft: TaskPositionRefreshDraft | null } = { draft: null }, validate = createValidator(TaskPositionRefreshDraftSchema);
  const executor = new WaterPositionQueryExecutor({ ...env.options, store: {
    readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
    async commit(draft) { const checked = validate(draft); if (!checked.valid) throw new Error("Query draft unavailable."); captured.draft = checked.value;
      return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message: "Capture only." }; },
  } });
  expect((await executor.execute(input)).status).toBe(Status.Blocked);
  if (!captured.draft) throw new Error("Query not captured."); return captured.draft;
}
describe("加水定位零位移推进", () => {
  it.each([TransferStage.Lift, TransferStage.Move, TransferStage.Lower, TransferStage.LiftAfter] as const)("%s 无需运动版本即可推进，只发布任务且不派发", async stage => {
    const env = await setup(zeroContext(stage)), before = env.context;
    expect((await env.executor.advance(request(before.task))).status).toBe(Status.Succeeded);
    const expected = { [TransferStage.Lift]: TransferStage.Move, [TransferStage.Move]: TransferStage.Lower,
      [TransferStage.Lower]: TransferStage.Valve, [TransferStage.LiftAfter]: TransferStage.Done };
    expect(env.writer.readTask(before.task.entity_id)?.value).toMatchObject({ task_version: 3, progress_seq: 2, inflight_unit: null,
      budgets: before.task.value.budgets, progress: { node_index: 6, pending_unit_id: null, transfer_progress: { stage: expected[stage], pending_unit_id: null } } });
    expect(env.writer.readDevice(before.device.entity_id)).toEqual(before.device); expect(env.submit).not.toHaveBeenCalled();
    expect(before.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(before.inventories);
    const source = replay(env.files); expect(source.readTask(before.task.entity_id)).toEqual(env.writer.readTask(before.task.entity_id));
    expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  }, 30000);
  it("零位移草稿和记录排除单元及原生通信编号", async () => {
    const env = await setup(), req = request(env.context.task), draft = prepareWaterPositionAdvance({ ...env.context, now_ms: 1500 }, req.commit_id, { operation_id: req.operation_id });
    const validate = createValidator(SimulationPositionAdvanceDraftSchema), boundary = replay(env.files).status().last_verified_boundary!;
    const { event_type, correlation, payload, ...fields } = draft;
    const metadata = { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
      service_instance_id: binding.service_instance_id, segment_id: segment, recorded_at: "1970-01-01T00:00:02.000Z" };
    expect(() => env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, metadata)).not.toThrow();
    for (const extra of [{ unit_id: randomUUID() }, { communication_generation: binding.communication_generation }, { pico_request_id: 7 }]) {
      const forged = { ...draft, correlation: { ...correlation, ...extra } };
      expect(validate(forged).valid).toBe(false);
      expect(() => env.codec.encode({ event_type, correlation: forged.correlation, payload: { ...payload, ...fields } }, metadata)).toThrow();
    }
  });
  it("非零位移及旧请求在写入前拒绝", async () => {
    const env = await setup(createWaterPositionContext()), bytes = Buffer.from(env.files.bytes), input = request(env.context.task);
    expect((await env.executor.advance(input)).status).toBe(Status.Rejected);
    expect(await env.executor.advance({ ...input, expected_task_version: 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
    expect(await env.executor.advance({ ...input, identity: { ...input.identity, node_id: fixtureId(1999) } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
    expect(env.files.bytes).toEqual(bytes); expect(env.submit).not.toHaveBeenCalled(); expect(env.executor.status().blocked).toBe(false);
  });
  it("设备版本、任务替换及失效依赖不能伪造零位移推进", async () => {
    const env = await setup(), req = request(env.context.task), draft = prepareWaterPositionAdvance({ ...env.context, now_ms: 1500 }, req.commit_id, { operation_id: req.operation_id });
    const bytes = Buffer.from(env.files.bytes), bad = [{ ...draft, payload: { ...draft.payload, expected_device_version: 99 } },
      { ...draft, changes: [{ ...draft.changes[0], replacement: { ...draft.changes[0].replacement, value: { ...draft.changes[0].replacement.value, budgets: [] } } }] }];
    for (const forged of bad) expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
    const task = structuredClone(env.context.task);
    if (task.value.progress) Reflect.set(task.value.progress.dependency_versions, "device_state_version", 999);
    expect(() => prepareWaterPositionAdvance({ ...env.context, task }, randomUUID(), { operation_id: randomUUID() })).toThrow();
    expect(env.files.bytes).toEqual(bytes); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
  });
  it("同步前保留旧任务并共用忙碌门禁，成功后发布", async () => {
    const env = await setup(), entered = gate(), released = gate(), before = env.context.task;
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.executor.advance(request(before));
    try {
      await entered.promise; expect(env.writer.readTask(before.entity_id)).toEqual(before);
      expect(await env.executor.advance(request(before))).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      const queued = env.writer.commit(prepareWaterPositionAdvance({ ...env.context, now_ms: 1500 }, randomUUID(), { operation_id: randomUUID() }));
      released.release(); expect((await pending).status).toBe(Status.Succeeded);
      const published = env.writer.readTask(before.entity_id); expect((await queued).status).toBe(WriteStatus.Rejected);
      expect(env.writer.readTask(before.entity_id)).toEqual(published); expect(env.submit).not.toHaveBeenCalled();
    } finally { released.release(); }
  });
  it("前序查询先发布任务及设备变化，排队零位移出队时拒绝", async () => {
    const env = await waterPositionRuntime(false, { z: 0, target_xy: true, missing_versions: true }), entered = gate(), released = gate();
    try {
      const lift = request(env.current().task); expect((await env.position.advance(lift)).status).toBe(Status.Succeeded);
      env.files.beforeSync = async () => {
        const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (record.event_type === JournalEventType.TaskPositionRefreshed) { entered.release(); await released.promise; }
      };
      const query = env.query.execute({ ...env.queryRequest(), position_operation_id: lift.operation_id, position_commit_id: lift.commit_id });
      await entered.promise; const before = env.current(), queued = env.position.advance(request(before.task));
      expect(env.current()).toEqual(before); released.release(); expect((await query).status).toBe(Status.Succeeded);
      const published = env.current(); expect(published.task.version).toBe(before.task.version + 1); expect(published.device.version).toBe(before.device.version + 1);
      expect(await queued).toMatchObject({ status: Status.Blocked, code: Code.AdvanceNotDurable }); expect(env.current()).toEqual(published);
    } finally { released.release(); await env.port.close(); }
  });
  it("同步失败保留原任务与设备并阻塞后续推进", async () => {
    const env = await setup(); env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected zero position failure.", write_outcome: WriteOutcome.Uncertain };
    expect(await env.executor.advance(request(env.context.task))).toMatchObject({ status: Status.Blocked, code: Code.AdvanceNotDurable });
    expect(env.writer.readTask(env.context.task.entity_id)).toEqual(env.context.task); expect(env.writer.readDevice(env.context.device.entity_id)).toEqual(env.context.device);
    expect((await env.executor.advance(request(env.context.task))).status).toBe(Status.Blocked); expect(env.submit).not.toHaveBeenCalled();
  });
  it.each([false, true])("模拟Pico衔接零位移、查询与下针（独立Worker=%s）", async worker => {
    const env = await waterPositionRuntime(worker, { z: 0, target_xy: worker, missing_versions: true });
    try {
      const submit = vi.spyOn(env.port, "submit"), lift = request(env.current().task);
      expect((await env.position.advance(lift)).status).toBe(Status.Succeeded);
      let anchor = { position_operation_id: lift.operation_id, position_commit_id: lift.commit_id };
      if (worker) {
        const move = request(env.current().task); expect((await env.position.advance(move)).status).toBe(Status.Succeeded);
        anchor = { position_operation_id: move.operation_id, position_commit_id: move.commit_id };
      }
      expect(submit).not.toHaveBeenCalled();
      expect((await env.query.execute({ ...env.queryRequest(), ...anchor })).status).toBe(Status.Succeeded);
      if (!worker) { await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); }
      await env.motion(); expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Valve } });
      expect(env.current().task.value.budgets).toEqual(env.input.task.value.budgets); expect(env.current().device.value.liquid_path).toEqual(env.input.device.value.liquid_path);
      const source = replay(env.files); expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
    } finally { await env.port.close(); }
  }, 30000);
  it("新零位移替代旧定位依据，写入器与重放均拒绝旧查询", async () => {
    const env = await waterPositionRuntime(false, { z: 0, target_xy: true, missing_versions: true });
    try {
      const lift = request(env.current().task); expect((await env.position.advance(lift)).status).toBe(Status.Succeeded);
      const move = request(env.current().task); expect((await env.position.advance(move)).status).toBe(Status.Succeeded);
      const draft = await captureQuery(env, { ...env.queryRequest(), position_operation_id: lift.operation_id, position_commit_id: lift.commit_id });
      const before = env.current(), bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      const source = replay(env.files), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
      const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
        prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: binding.service_instance_id,
        segment_id: segment, recorded_at: "1970-01-01T00:00:02.000Z" });
      expect(() => source.consumeLine(encoded.bytes, segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      expect(source.readTask(env.input.task.entity_id)).toEqual(before.task); expect(source.readDevice(env.input.device.entity_id)).toEqual(before.device);
    } finally { await env.port.close(); }
  });
  it("正式恢复发布后，旧定位依据及查询事实不能继续刷新", async () => {
    const env = await waterPositionRuntime(false, { z: 0, target_xy: true, missing_versions: true });
    try {
      const lift = request(env.current().task); expect((await env.position.advance(lift)).status).toBe(Status.Succeeded);
      const move = request(env.current().task); expect((await env.position.advance(move)).status).toBe(Status.Succeeded);
      const draft = await captureQuery(env, { ...env.queryRequest(), position_operation_id: move.operation_id, position_commit_id: move.commit_id });
      const source = replay(env.files).finalizeForRecovery(), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, service_instance_id: binding.service_instance_id, segment_id: fixtureId(1902),
        initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, enable_simulation_commits: true, recovery_source: source });
      expect((await writer.commitRecovery({ recovery_event_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(env.input.task.entity_id), device = writer.readDevice(env.input.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.version).toBe(env.current().task.version + 1); expect(device?.version).toBe(env.current().device.version + 1);
      expect(await writer.commit(draft)).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict });
      expect(writer.readTask(env.input.task.entity_id)).toEqual(task); expect(writer.readDevice(env.input.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
  it("零位移后的最近定位提交与查询事实交接复制，原查询保持独立", async () => {
    const env = await waterPositionRuntime(false, { z: 0, target_xy: true, missing_versions: true });
    try {
      const lift = request(env.current().task); expect((await env.position.advance(lift)).status).toBe(Status.Succeeded);
      const move = request(env.current().task); expect((await env.position.advance(move)).status).toBe(Status.Succeeded);
      const queryRequest = { ...env.queryRequest(), position_operation_id: move.operation_id, position_commit_id: move.commit_id };
      const draft = await captureQuery(env, queryRequest);
      const original = replay(env.files), before = original.readTask(env.input.task.entity_id), boundary = original.status().last_verified_boundary!;
      const copy = SimulationJournalReplay.takeRecoveryState(original.finalizeForRecovery(), 2, boundary, fixtureId(1801));
      const prepared = copy.business.prepare(snapshotBusinessCommit(draft, true));
      expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready); if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Copied position anchor unavailable.");
      prepared.publish({ event_id: randomUUID(), record_seq: boundary.record_seq + 1, record_hash: "a".repeat(64), segment_id: fixtureId(1801), storage_epoch: 2 });
      expect(copy.business.readTask(env.input.task.entity_id)).toEqual(draft.changes[0].replacement);
      expect(original.readTask(env.input.task.entity_id)).toEqual(before);
      expect(original.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
    } finally { await env.port.close(); }
  });
});
