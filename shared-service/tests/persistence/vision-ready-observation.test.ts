import { createHash, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionReadyObservationDraftSchema, VisionReadyObservationRecordSchema } from "../../../contracts/src/vision-ready-observation.js";
import { TitrationVisionSession, VisionSessionPhase } from "../../src/application/tasks/titration/titration-vision-session.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { JournalReplayStatus } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { flushVisionMicrotasks, visionBindingId, visionParent } from "../fixtures/titration-vision.js";
import { createVisionObservationSession, replayVisionObservation, restoreVisionObservationJournal, visionObservationDraft,
  visionObservationGate, visionObservationViews, visionReadyObservationRuntime } from "../fixtures/vision-ready-observation.js";
import type { VisionObservationJournal } from "../fixtures/vision-ready-observation.js";

const runtimes: Awaited<ReturnType<typeof visionReadyObservationRuntime>>[] = [];
async function setup() { return restoreVisionObservationJournal(runtimes[0]!.seed); }
async function prepared(env: VisionObservationJournal, binding_id = visionBindingId) {
  const observation = createVisionObservationSession(env, binding_id);
  return { ...observation, ready: await observation.session.prepare(observation.request) };
}
function draft(ready: Awaited<ReturnType<typeof prepared>>["ready"]) {
  return { event_type: JournalEventType.VisionReadyObserved as const, ...visionObservationDraft(ready) };
}
function expectReplay(env: VisionObservationJournal) {
  const replay = replayVisionObservation(env), current = visionObservationViews(env);
  expect(replay.readTask(current.task.entity_id)).toEqual(current.task);
  expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) {
    if (!inventory) throw new Error("Inventory required.");
    expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  }
  expect(replay.status().last_verified_boundary).toEqual(env.writer.status().last_durable_boundary);
  return replay;
}

describe("可信视觉就绪事实持久化", () => {
  beforeAll(async () => {
    for (const completed of [false, true]) runtimes.push(await visionReadyObservationRuntime(completed));
  }, 120000);

  it.each([false, true])("真实Worker两入口就绪刷盘、索引、幂等及整链重放保持实体和空窗口（完整取液=%s）", async completed => {
    const env = runtimes[Number(completed)]!, before = visionObservationViews(env), parent = visionParent(env.current());
    const boundary = env.writer.status().last_durable_boundary!, calls = env.files.calls.length;
    expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(parent).toMatchObject({ stage: TitrationStage.Vision, dose_epoch: null, active_segment: null,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", transfer_progress: { stage: TransferStage.Done } });
    expect(env.ready.binding.service_instance_id).toBe(env.service_instance_id);
    expect(env.writer.readVisionReady(visionBindingId)).toBeNull();
    expect(env.writer.readLatestVisionReady(before.task.entity_id)).toBeNull();
    const result = await env.writer.recordVisionReady(env.session, visionBindingId);
    if (result.status !== WriteStatus.Durable) throw new Error("Durable vision observation required.");
    const saved = { ready: env.ready, receipt: result.receipt }, bytes = Buffer.from(env.files.bytes);
    expect(result.receipt.record_seq).toBe(boundary.record_seq + 1);
    expect(Object.isFrozen(result.receipt)).toBe(true);
    expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
    expect(env.writer.readLatestVisionReady(before.task.entity_id)).toEqual(saved);
    const record: unknown = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
    expect(createValidator(VisionReadyObservationRecordSchema)(record).valid).toBe(true);
    expect(record).toMatchObject({ event_type: JournalEventType.VisionReadyObserved, service_instance_id: env.service_instance_id,
      correlation: draft(env.ready).correlation, payload: { ready: env.ready } });
    expect(await env.writer.recordVisionReady(env.session, visionBindingId)).toEqual(result);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    expect(visionObservationViews(env)).toEqual(before);
    const replay = expectReplay(env);
    expect(replay.readVisionReady(visionBindingId)).toEqual(saved);
    expect(replay.readLatestVisionReady(before.task.entity_id)).toEqual(saved);
    env.vision.disconnect(); env.session.release(visionBindingId);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
  });

  it("伪造原型和真实实例的普通同名状态不能绕过构造身份及实际就绪", async () => {
    const env = await setup(), active = await prepared(env), bytes = Buffer.from(env.files.bytes), before = visionObservationViews(env);
    const fakeState = { request: { binding_id: visionBindingId }, phase: VisionSessionPhase.Ready, value: active.ready };
    const forged = Object.setPrototypeOf({ session: fakeState, checkedReady: () => {} }, TitrationVisionSession.prototype);
    expect(forged instanceof TitrationVisionSession).toBe(true);
    expect(() => TitrationVisionSession.prototype.ready.call(forged as unknown as TitrationVisionSession, visionBindingId)).toThrow(TypeError);
    expect((await env.writer.recordVisionReady(forged as unknown as TitrationVisionSession, visionBindingId)).status).toBe(WriteStatus.Rejected);
    const idle = createVisionObservationSession(env);
    Reflect.set(idle.session, "session", fakeState); Reflect.set(idle.session, "checkedReady", () => {});
    Reflect.set(idle.session, "ready", () => active.ready);
    expect(TitrationVisionSession.prototype.ready.call(idle.session, visionBindingId)).toBeNull();
    expect((await env.writer.recordVisionReady(idle.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readVisionReady(visionBindingId)).toBeNull(); expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
    active.session.release(visionBindingId);
  });

  it("真实会话断开后覆盖公开ready和普通校验方法仍不能写入事实", async () => {
    const env = await setup(), active = await prepared(env), bytes = Buffer.from(env.files.bytes);
    active.vision.disconnect(); Reflect.set(active.session, "ready", () => active.ready); Reflect.set(active.session, "checkedReady", () => {});
    expect(active.session.ready(visionBindingId)).toEqual(active.ready);
    expect((await env.writer.recordVisionReady(active.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readVisionReady(visionBindingId)).toBeNull(); expect(env.files.bytes).toEqual(bytes); active.session.release(visionBindingId);
  });

  it("未就绪、已释放、断开、DTO及错误实例拒绝，日志和实体保持", async () => {
    const env = await setup(), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    const idle = createVisionObservationSession(env);
    expect((await env.writer.recordVisionReady(idle.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    const loading = createVisionObservationSession(env, randomUUID(), { load_delay_ms: 10 });
    const pending = loading.session.prepare(loading.request); await flushVisionMicrotasks();
    expect((await env.writer.recordVisionReady(loading.session, loading.request.binding_id)).status).toBe(WriteStatus.Rejected);
    loading.clock.advance(10); await pending; loading.session.release(loading.request.binding_id);
    expect((await env.writer.recordVisionReady(loading.session, loading.request.binding_id)).status).toBe(WriteStatus.Rejected);
    const disconnected = await prepared(env); disconnected.vision.disconnect();
    expect((await env.writer.recordVisionReady(disconnected.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    const active = await prepared(env);
    for (const dto of [active.ready, { ready: () => active.ready }])
      expect((await env.writer.recordVisionReady(dto as unknown as TitrationVisionSession, visionBindingId)).status).toBe(WriteStatus.Rejected);
    const wrong = createVisionObservationSession(env, randomUUID(), {}, () => env.current(), randomUUID());
    await wrong.session.prepare(wrong.request);
    expect((await env.writer.recordVisionReady(wrong.session, wrong.request.binding_id)).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
    expect(env.writer.readLatestVisionReady(before.task.entity_id)).toBeNull();
    active.session.release(visionBindingId); wrong.session.release(wrong.request.binding_id);
  });

  it("会话从已改设备版本完成真实就绪，writer持久化状态原实体仍拒绝", async () => {
    const env = await setup(), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    const changed = { ...env.current(), device: { ...before.device, version: before.device.version + 1 } };
    const observation = createVisionObservationSession(env, visionBindingId, {}, () => changed);
    const ready = await observation.session.prepare(observation.request);
    expect(observation.session.ready(visionBindingId)).toEqual(ready);
    expect(ready.binding.device_version).toBe(before.device.version + 1);
    expect((await env.writer.recordVisionReady(observation.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readVisionReady(visionBindingId)).toBeNull(); expect(env.files.bytes).toEqual(bytes);
    expect(visionObservationViews(env)).toEqual(before); observation.session.release(visionBindingId);
  });

  it("同binding不同connection冲突，新binding更新最新索引并保留原历史", async () => {
    const env = await setup(), original = await prepared(env), first = await env.writer.recordVisionReady(original.session, visionBindingId);
    expect(first.status).toBe(WriteStatus.Durable);
    const saved = env.writer.readVisionReady(visionBindingId), bytes = Buffer.from(env.files.bytes);
    original.session.release(visionBindingId);
    const conflict = createVisionObservationSession(env, visionBindingId, { connection_id: randomUUID() });
    await conflict.session.prepare(conflict.request);
    expect(await env.writer.recordVisionReady(conflict.session, visionBindingId)).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict });
    expect(env.files.bytes).toEqual(bytes); expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
    conflict.session.release(visionBindingId);
    const nextId = randomUUID(), next = await prepared(env, nextId);
    expect((await env.writer.recordVisionReady(next.session, nextId)).status).toBe(WriteStatus.Durable);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
    expect(env.writer.readLatestVisionReady(env.current().task.entity_id)).toEqual(env.writer.readVisionReady(nextId));
    const replay = expectReplay(env);
    expect(replay.readVisionReady(visionBindingId)).toEqual(saved);
    expect(replay.readLatestVisionReady(env.current().task.entity_id)).toEqual(env.writer.readVisionReady(nextId));
    next.session.release(nextId);
  });

  it("同步前索引未发布，排队期间释放的真实会话在追加前拒绝", async () => {
    const env = await setup(), first = await prepared(env), secondId = randomUUID(), second = await prepared(env, secondId);
    const before = visionObservationViews(env), status = env.writer.status(), entered = visionObservationGate(), released = visionObservationGate();
    const calls = env.files.calls.length;
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.recordVisionReady(first.session, visionBindingId);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Vision observation did not reach sync."); })]);
      expect(env.writer.readVisionReady(visionBindingId)).toBeNull();
      expect(env.writer.readLatestVisionReady(before.task.entity_id)).toBeNull();
      expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
      expect(env.writer.status().durable_offset).toBe(status.durable_offset); expect(visionObservationViews(env)).toEqual(before);
      const queued = env.writer.recordVisionReady(second.session, secondId); second.session.release(secondId);
      released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(env.writer.readVisionReady(secondId)).toBeNull();
      expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]); expectReplay(env);
    } finally { released.release(); await pending; first.session.release(visionBindingId); }
  });

  it("同步失败保持旧索引、实体和持久边界，后续写入返回原故障", async () => {
    const env = await setup(), first = await prepared(env);
    expect((await env.writer.recordVisionReady(first.session, visionBindingId)).status).toBe(WriteStatus.Durable);
    const saved = env.writer.readVisionReady(visionBindingId), before = visionObservationViews(env), status = env.writer.status();
    const nextId = randomUUID(), next = await prepared(env, nextId);
    env.files.syncFault = { operation: "sync", phase: "flush", code: "vision_sync_fault", platform_code: null,
      message: "Injected vision sync failure.", write_outcome: WriteOutcome.Uncertain };
    const failed = await env.writer.recordVisionReady(next.session, nextId), bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
    expect(failed).toMatchObject({ status: WriteStatus.StorageFault, phase: "sync", code: "vision_sync_fault",
      last_durable_boundary: status.last_durable_boundary, storage_epoch: status.storage_epoch + 1 });
    expect(env.writer.readVisionReady(nextId)).toBeNull(); expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
    expect(env.writer.readLatestVisionReady(before.task.entity_id)).toEqual(saved); expect(visionObservationViews(env)).toEqual(before);
    expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
    expect(env.writer.status().durable_offset).toBe(status.durable_offset);
    expect(await env.writer.recordVisionReady(next.session, nextId)).toBe(failed);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
    const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
    expect(replay.readVisionReady(visionBindingId)).toEqual(saved); expect(replay.readVisionReady(nextId)).toBeNull();
    first.session.release(visionBindingId); next.session.release(nextId);
  });

  it("recordFact和commit伪装视觉事实拒绝，公开结果与回执副本突变不影响持久化状态", async () => {
    const env = await setup(), observation = await prepared(env), candidate = draft(observation.ready), bytes = Buffer.from(env.files.bytes);
    expect(createValidator(VisionReadyObservationDraftSchema)(candidate).valid).toBe(true);
    expect((await env.writer.recordFact(candidate as unknown as Parameters<AuthoritativeJournalStore["recordFact"]>[0])).status).toBe(WriteStatus.Rejected);
    const disguised = { ...candidate, commit_id: randomUUID(), input_event_ids: [], settlement_keys: [], changes: [] };
    expect((await env.writer.commit(disguised as unknown as Parameters<AuthoritativeJournalStore["commit"]>[0])).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(env.writer.readVisionReady(visionBindingId)).toBeNull();
    const result = await env.writer.recordVisionReady(observation.session, visionBindingId);
    expect(result.status).toBe(WriteStatus.Durable);
    const saved = env.writer.readVisionReady(visionBindingId)!, publicCopy = env.writer.readVisionReady(visionBindingId)!;
    const latestCopy = env.writer.readLatestVisionReady(env.current().task.entity_id)!;
    expect(publicCopy).not.toBe(latestCopy); expect(publicCopy.ready.binding).not.toBe(latestCopy.ready.binding);
    Reflect.set(publicCopy.ready.binding, "project_hash", "f".repeat(64)); Reflect.set(publicCopy.receipt, "event_id", randomUUID());
    Reflect.set(latestCopy.ready, "camera_ready", false); Reflect.set(latestCopy.receipt, "record_seq", 1);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(saved);
    expect(env.writer.readLatestVisionReady(env.current().task.entity_id)).toEqual(saved);
    const replay = expectReplay(env), replayCopy = replay.readVisionReady(visionBindingId)!;
    Reflect.set(replayCopy.ready.binding, "device_version", 1); Reflect.set(replayCopy.receipt, "record_hash", "0".repeat(64));
    expect(replay.readVisionReady(visionBindingId)).toEqual(saved);
    expect(await env.writer.recordVisionReady(observation.session, visionBindingId)).toEqual(result);
    observation.session.release(visionBindingId);
  });

  it("合法schema及重算hash的服务、关联、项目、版本和false ready篡改在重放拒绝", async () => {
    const env = await setup(), observation = await prepared(env), before = visionObservationViews(env);
    const source = replayVisionObservation(env), boundary = source.status().last_verified_boundary!;
    const encoded = env.codec.encode(draft(observation.ready), { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
      event_id: randomUUID(), recorded_at: new Date().toISOString(), service_instance_id: env.service_instance_id, segment_id: env.segment });
    const checked = createValidator(VisionReadyObservationRecordSchema)(encoded.record);
    if (!checked.valid) throw new Error("Strict vision record required.");
    const recordTemplate = checked.value;
    const edits: ((record: typeof recordTemplate) => void)[] = [
      record => { Reflect.set(record, "service_instance_id", randomUUID()); },
      record => { Reflect.set(record.correlation, "action_id", randomUUID()); },
      record => { Reflect.set(record.payload.ready.binding, "vision_project_id", randomUUID()); },
      record => { Reflect.set(record.payload.ready.binding, "project_hash", "f".repeat(64)); },
      record => { Reflect.set(record.payload.ready.binding, "device_version", record.payload.ready.binding.device_version + 1); },
      record => { Reflect.set(record.payload.ready, "camera_ready", false); },
      record => { Reflect.set(record.payload.ready, "model_ready", false); },
    ];
    for (const edit of edits) {
      const record = structuredClone(recordTemplate); edit(record);
      const unsigned = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "record_hash"));
      Reflect.set(record, "record_hash", createHash("sha256").update(canonicalJson(unsigned)).digest("hex"));
      expect(createValidator(VisionReadyObservationRecordSchema)(record).valid).toBe(true);
      const replay = replayVisionObservation(env);
      expect(() => replay.consumeLine(Buffer.from(`${canonicalJson(record)}\n`), env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
      expect(replay.readVisionReady(visionBindingId)).toBeNull(); expect(replay.readLatestVisionReady(before.task.entity_id)).toBeNull();
      expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readDevice(before.device.entity_id)).toEqual(before.device);
    }
    expect(visionObservationViews(env)).toEqual(before); observation.session.release(visionBindingId);
  });

  it("正式恢复保留就绪历史及空dose，恢复门和恢复后持久化状态均拒绝旧真实会话", async () => {
    const env = await setup(), observation = await prepared(env);
    expect((await env.writer.recordVisionReady(observation.session, visionBindingId)).status).toBe(WriteStatus.Durable);
    const before = visionObservationViews(env), source = replayVisionObservation(env, env.files.bytes, 2);
    const saved = source.readVisionReady(visionBindingId), files = new MemoryJournalFiles(), segment = randomUUID();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, storage_epoch: 2,
      last_durable_boundary: source.status().last_verified_boundary, service_instance_id: env.service_instance_id, segment_id: segment,
      enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect(writer.readVisionReady(visionBindingId)).toEqual(saved);
    expect((await writer.recordVisionReady(observation.session, visionBindingId)).status).toBe(WriteStatus.Rejected); expect(files.bytes.length).toBe(0);
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: 30000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
    expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: before.task.value.budgets, progress: { dose_epoch: null, active_segment: null } });
    expect(device?.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
    expect(observation.session.ready(visionBindingId)).toEqual(observation.ready);
    expect((await writer.recordVisionReady(observation.session, visionBindingId)).status).toBe(WriteStatus.Rejected);
    expect(writer.readVisionReady(visionBindingId)).toEqual(saved); expect(writer.readLatestVisionReady(before.task.entity_id)).toEqual(saved);
    expect(files.bytes).toEqual(bytes); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device);
    for (const inventory of before.inventories) {
      if (!inventory) throw new Error("Inventory required.");
      expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    }
    const copy = writer.readVisionReady(visionBindingId)!; Reflect.set(copy.receipt, "event_id", randomUUID());
    expect(source.readVisionReady(visionBindingId)).toEqual(saved); expect(writer.readVisionReady(visionBindingId)).toEqual(saved);
    const replay = replayVisionObservation(env, env.files.bytes, 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readVisionReady(visionBindingId)).toEqual(saved); expect(replay.readTask(before.task.entity_id)).toEqual(task);
    expect(replay.readDevice(before.device.entity_id)).toEqual(device); observation.session.release(visionBindingId);
  });
});
