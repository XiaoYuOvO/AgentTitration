import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { LocalTaskControlDraftSchema, TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, TitrationRefillCommitSchema, TitrationRefillRecordSchema } from "../../../contracts/src/titration-lifecycle-commit.js";
import { RefillRequestPhase, RefillStage } from "../../../contracts/src/titration-progress.js";
import { titrationRefillSettlementKey } from "../../../contracts/src/titration-refill.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareTitrationRefillCommit } from "../../src/application/tasks/titration-refill-commit.js";
import { TitrationVisionSession } from "../../src/application/tasks/titration-vision-session.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { JournalReplayStatus, SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { refillPreparationInput, refillWriteInput, restoreTitrationRefillRuntime, titrationRefillRuntime } from "../fixtures/titration-refill-runtime.js";
import { segmentParent } from "../fixtures/titration-segment.js";
import { segmentExecutionRequest, segmentWriteInput } from "../fixtures/titration-segment-runtime.js";
import { createVisionObservationSession, replayVisionObservation, visionObservationGate, visionObservationViews } from "../fixtures/vision-ready-observation.js";
import type { VisionObservationJournal } from "../fixtures/vision-ready-observation.js";
import { rehashVisionWindowRecord, visionWindowBlockingFact } from "../fixtures/vision-window.js";

let runtime: Awaited<ReturnType<typeof titrationRefillRuntime>>;
function expectReplay(env: VisionObservationJournal) {
  const replay = replayVisionObservation(env), current = visionObservationViews(env);
  expect(replay.readTask(current.task.entity_id)).toEqual(current.task);
  expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) {
    if (!inventory) throw new Error("Current refill inventory required.");
    expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  }
  expect(replay.status().last_verified_boundary).toEqual(env.writer.status().last_durable_boundary);
  return replay;
}
function originalRefill() {
  const saved = runtime.writer.readTitrationRefill(runtime.request.request_id);
  if (!saved) throw new Error("Original durable refill required.");
  return saved;
}
function expectDeepFrozen(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) expectDeepFrozen(child);
}

describe("滴定补取专用提交与请求处理历史", () => {
  beforeAll(async () => { runtime = await titrationRefillRuntime(); }, 120000);
  afterAll(async () => { if (runtime) { runtime.session.release(runtime.binding_id); await runtime.port.close(); } });

  it("真实100nl后450nl补取只发布Refill/Lift，保留4步用量和设备库存并整链重放", async () => {
    const env = runtime, before = visionObservationViews(env), identity = refillWriteInput(env), input = refillPreparationInput(env, identity);
    const candidate = prepareTitrationRefillCommit(input, identity), calls = env.files.calls.length, bytes = Buffer.from(env.files.bytes);
    expect(createValidator(TitrationRefillCommitSchema)(candidate).valid).toBe(true); expectDeepFrozen(candidate);
    expect(input.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
      value: { volume_nl: { numerator: "801", denominator: "2" } } });
    expect(input.device.value.resources.SYRINGE.position.value).toBe(96);
    expect(input.task.value.snapshot.resource_profiles.SYRINGE.max_position).toBe(200000);
    expect(input.task.value.budgets[0]).toMatchObject({ budget_nl: "575", used_steps: "4", reserved_steps: "0" });
    expect(segmentParent(input)).toMatchObject({ stage: TitrationStage.Vision, used_steps: "4", reserved_steps: "0",
      active_segment: null, transfer_progress: { stage: TransferStage.Done } });
    expect(candidate.payload).toMatchObject({ operation: TitrationLifecycleOperation.PrepareRefill, action_result: null,
      segment_accepted: false, request: identity.request, binding: env.window.draft.payload.binding,
      window_commit_id: env.window.draft.commit_id, device_id: input.device.entity_id, expected_device_version: input.device.version,
      transfer_node_id: identity.transfer_node_id, now_ms: identity.now_ms });
    const inventory = input.inventories.find(value => value.entity_id === candidate.payload.inventory_id);
    if (!inventory) throw new Error("Selected refill inventory required.");
    expect(candidate.payload.expected_inventory_version).toBe(inventory.version);
    expect(candidate.correlation).toEqual({ task_id: env.request.task_id, action_id: env.request.action_id,
      vision_session_id: env.request.vision_session_id, request_id: env.request.request_id,
      logical_operation_id: env.request.logical_operation_id, operation_id: identity.operation_id });
    expect(candidate.input_event_ids).toEqual([env.window.receipt.event_id]);
    expect(candidate.settlement_keys).toEqual([titrationRefillSettlementKey(env.request.request_id)]);
    expect(candidate.changes).toHaveLength(1);
    expect(candidate.changes[0]).toMatchObject({ entity_kind: EntityKind.Task, expected_version: before.task.version });
    expect(() => prepareTitrationRefillCommit(input, { ...identity, request: { ...identity.request, volume_ml: 0.0004 } })).toThrow();
    expect(visionObservationViews(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    const committed = await env.writer.startTitrationRefill(env.session, env.binding_id, identity);
    if (committed.status !== WriteStatus.Durable) throw new Error(`Durable refill required: ${JSON.stringify(committed)}`);
    expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    const current = visionObservationViews(env), saved = env.writer.readTitrationRefill(env.request.request_id);
    expect(saved).toEqual({ segment_accepted: false, draft: candidate, receipt: committed.receipt });
    expect(current.task).toEqual(candidate.changes[0].replacement);
    expect(segmentParent(current)).toMatchObject({ stage: TitrationStage.Refill, refill_stage: RefillStage.Lift, dose_epoch: null,
      used_steps: "4", reserved_steps: "0", active_segment: null, pending_unit_id: null,
      refill_request: { request_id: env.request.request_id, logical_operation_id: env.request.logical_operation_id,
        dose_epoch: env.request.dose_epoch, phase: RefillRequestPhase.Refilling },
      transfer_progress: { node_id: identity.transfer_node_id, stage: TransferStage.Lift, selected_steps: "199904", pending_unit_id: null } });
    expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.task.value.inflight_unit).toBeNull();
    expect(current.task.value.snapshot).toEqual(before.task.value.snapshot);
    expect(current.device).toEqual(before.device); expect(current.inventories).toEqual(before.inventories);
    const appended = env.files.bytes.subarray(bytes.length).toString("utf8").trimEnd().split("\n");
    expect(appended).toHaveLength(1);
    expect(createValidator(TitrationRefillRecordSchema)(JSON.parse(appended[0]!)).valid).toBe(true);
    expect(JSON.parse(appended[0]!).event_type).toBe(JournalEventType.TitrationLifecycleCommitted);
    expect(env.writer.readTitrationSegment(env.request.request_id)).toBeNull();
    const replay = expectReplay(env);
    expect(replay.readTitrationRefill(env.request.request_id)).toEqual(saved);
    expect(replay.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(env.writer.readTitrationSegment(env.seed.first_input.request.request_id));
    expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(env.window);
  });

  it("同原请求更换内部身份或字段顺序返回原回执，内容冲突及有限段类别互斥", async () => {
    const env = runtime, saved = originalRefill(), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
    const reordered = Object.fromEntries(Object.entries(env.request).reverse()) as typeof env.request;
    for (const request of [env.request, reordered]) {
      expect(await env.writer.startTitrationRefill(env.session, env.binding_id, { ...refillWriteInput(env), request })).toEqual({
        status: WriteStatus.AlreadyCommitted, commit_id: saved.draft.commit_id, receipt: saved.receipt });
    }
    for (const patch of [{ volume_ml: 0.0004 }, { logical_operation_id: randomUUID() }, { dose_epoch: randomUUID() }])
      expect((await env.writer.startTitrationRefill(env.session, env.binding_id, { ...refillWriteInput(env), request: { ...env.request, ...patch } })).status).toBe(WriteStatus.Rejected);
    const reserve = segmentExecutionRequest(env.window, 0.0001);
    Reflect.set(reserve, "request", { ...env.request, volume_ml: 0.0001 });
    expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, segmentWriteInput(reserve, Date.now()))).status).toBe(WriteStatus.Rejected);
    for (const request of [env.seed.first_input.request, { ...env.seed.first_input.request, volume_ml: 0.00045 }])
      expect((await env.writer.startTitrationRefill(env.session, env.binding_id, { ...refillWriteInput(env), request })).status).toBe(WriteStatus.Rejected);
    const copy = env.writer.readTitrationRefill(env.request.request_id)!;
    Reflect.set(copy, "segment_accepted", true); Reflect.set(copy.receipt, "event_id", randomUUID());
    Reflect.set(copy.draft.payload.request, "volume_ml", 0.0001);
    expect(env.writer.readTitrationRefill(env.request.request_id)).toEqual(saved);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls); expect(visionObservationViews(env)).toEqual(before);
    expect(segmentParent(env.current()).dose_epoch).toBeNull(); expectReplay(env);
  });

  it("首次sync期间并发同规范请求更换身份仍只追加一次并返回原回执", async () => {
    const env = await restoreTitrationRefillRuntime(runtime), before = visionObservationViews(env), first = refillWriteInput(env), calls = env.files.calls.length;
    expect((await env.writer.startTitrationRefill(env.session, env.binding_id, { ...first,
      request: { ...env.request, request_id: env.seed.first_input.request.request_id } })).status).toBe(WriteStatus.Rejected);
    expect(visionObservationViews(env)).toEqual(before); expect(env.files.bytes).toEqual(env.seed.bytes);
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.startTitrationRefill(env.session, env.binding_id, first);
    let queued: ReturnType<JournalWriter["startTitrationRefill"]> | undefined;
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Refill missed sync: ${JSON.stringify(result)}`); })]);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull();
      queued = env.writer.startTitrationRefill(env.session, env.binding_id, refillWriteInput(env));
      released.release(); const result = await pending;
      if (result.status !== WriteStatus.Durable) throw new Error("First durable refill required.");
      expect(await queued).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id: first.commit_id, receipt: result.receipt });
      expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
      expect(env.writer.readTitrationRefill(env.request.request_id)?.receipt).toEqual(result.receipt);
      expect(expectReplay(env).readTitrationRefill(env.request.request_id)).toEqual(env.writer.readTitrationRefill(env.request.request_id));
    } finally { released.release(); await pending; if (queued) await queued; env.session.release(env.binding_id); }
  });

  it("合法通用DTO、伪造原型及覆盖实例方法不能替代原真实私有会话", async () => {
    const env = await restoreTitrationRefillRuntime(runtime), identity = refillWriteInput(env), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    const candidate = prepareTitrationRefillCommit(refillPreparationInput(env, identity), identity), calls = env.files.calls.length;
    try {
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
      const forged = Object.setPrototypeOf({ connectedBinding: () => env.window.draft.payload.binding }, TitrationVisionSession.prototype);
      const idle = createVisionObservationSession(env);
      Reflect.set(idle.session, "connectedBinding", () => env.window.draft.payload.binding);
      for (const session of [candidate, env.window, forged, idle.session])
        expect((await env.writer.startTitrationRefill(session as TitrationVisionSession, env.binding_id, identity)).status).toBe(WriteStatus.Rejected);
      env.vision.disconnect(); Reflect.set(env.session, "connectedBinding", () => env.window.draft.payload.binding);
      expect((await env.writer.startTitrationRefill(env.session, env.binding_id, identity)).status).toBe(WriteStatus.Rejected);
      env.session.release(env.binding_id);
      expect((await env.writer.startTitrationRefill(env.session, env.binding_id, identity)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull(); expectReplay(env);
    } finally { env.session.release(env.binding_id); }
  });

  it("排队期间释放或断连在追加前拒绝，保留原开放窗口", async () => {
    for (const disconnect of [false, true]) {
      const env = await restoreTitrationRefillRuntime(runtime), before = visionObservationViews(env), identity = refillWriteInput(env), calls = env.files.calls.length;
      const entered = visionObservationGate(), released = visionObservationGate();
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const blocker = env.writer.recordFact(visionWindowBlockingFact(env, env.seed));
      let pending: ReturnType<JournalWriter["startTitrationRefill"]> | undefined;
      try {
        await Promise.race([entered.promise, blocker.then(() => { throw new Error("Queue blocker missed sync."); })]);
        pending = env.writer.startTitrationRefill(env.session, env.binding_id, identity);
        if (disconnect) env.vision.disconnect(); else env.session.release(env.binding_id);
        released.release(); expect((await blocker).status).toBe(WriteStatus.Durable); expect((await pending).status).toBe(WriteStatus.Rejected);
        expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]); expect(visionObservationViews(env)).toEqual(before);
        expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(env.window);
        expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull(); expectReplay(env);
      } finally { released.release(); await blocker; if (pending) await pending; env.session.release(env.binding_id); }
    }
  });

  it("合法任务取消先发布后，排队旧实体补取准备由当前业务状态拒绝", async () => {
    const env = await restoreTitrationRefillRuntime(runtime), before = visionObservationViews(env), identity = refillWriteInput(env);
    const cancelled = { ...before.task, version: before.task.version + 1, value: { ...before.task.value,
      status: TaskStatus.Cancelled, task_version: before.task.value.task_version + 1, cancel_intent: true,
      updated_at: new Date(identity.now_ms).toISOString(), finished_at: new Date(identity.now_ms).toISOString() } };
    const control = { event_type: JournalEventType.TaskControlCommitted, commit_id: randomUUID(),
      correlation: { task_id: before.task.entity_id, operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
      payload: { operation: TaskCommitOperation.Cancel, phase: null, action_result: null },
      changes: [{ entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: cancelled }] };
    const checked = createValidator(LocalTaskControlDraftSchema)(control);
    if (!checked.valid) throw new Error("Valid supported task cancellation required.");
    const entered = visionObservationGate(), released = visionObservationGate(), calls = env.files.calls.length;
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const blocker = env.writer.commit(checked.value);
    let pending: ReturnType<JournalWriter["startTitrationRefill"]> | undefined;
    try {
      await Promise.race([entered.promise, blocker.then(result => { throw new Error(`Cancellation missed sync: ${JSON.stringify(result)}`); })]);
      pending = env.writer.startTitrationRefill(env.session, env.binding_id, identity);
      released.release(); expect((await blocker).status).toBe(WriteStatus.Durable); expect((await pending).status).toBe(WriteStatus.Rejected);
      expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
      expect(env.current().task).toEqual(cancelled); expect(env.current().device).toEqual(before.device);
      expect(visionObservationViews(env).inventories).toEqual(before.inventories);
      expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull(); expectReplay(env);
    } finally { released.release(); await blocker; if (pending) await pending; env.session.release(env.binding_id); }
  });

  it("sync故障前后零发布，保留开放窗口、用量、库存和旧持久边界并阻塞后续写入", async () => {
    const env = await restoreTitrationRefillRuntime(runtime), before = visionObservationViews(env), status = env.writer.status(), identity = refillWriteInput(env);
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    env.files.syncFault = { operation: "sync", phase: "flush", code: "refill_sync_fault", platform_code: null,
      message: "Injected refill sync failure.", write_outcome: WriteOutcome.Uncertain };
    const pending = env.writer.startTitrationRefill(env.session, env.binding_id, identity);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Refill missed sync: ${JSON.stringify(result)}`); })]);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull();
      expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(env.window);
      expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
      released.release(); const failed = await pending;
      expect(failed).toMatchObject({ status: WriteStatus.StorageFault, phase: "sync", code: "refill_sync_fault" });
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationRefill(env.request.request_id)).toBeNull();
      expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(env.window);
      expect(env.writer.status()).toMatchObject({ durable_offset: status.durable_offset,
        last_durable_boundary: status.last_durable_boundary, storage_epoch: status.storage_epoch + 1 });
      const bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
      expect(await env.writer.startTitrationRefill(env.session, env.binding_id, refillWriteInput(env))).toEqual(failed);
      expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
      const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
      expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readDevice(before.device.entity_id)).toEqual(before.device);
      expect(replay.readTitrationRefill(env.request.request_id)).toBeNull(); expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(env.window);
      for (const inventory of before.inventories) expect(replay.readInventory(inventory!.entity_id)).toEqual(inventory);
    } finally { released.release(); await pending; env.session.release(env.binding_id); }
  });

  it("严格结构、原hash和合法Schema重算hash的窗口请求版本预算及选量篡改均拒绝", () => {
    const env = runtime, saved = originalRefill(), line = env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!;
    const checked = createValidator(TitrationRefillRecordSchema)(JSON.parse(line));
    if (!checked.valid) throw new Error("Original strict refill record required.");
    const template = checked.value, boundary = replayVisionObservation(env, env.seed.bytes).status().last_verified_boundary;
    const extra = structuredClone(template); Reflect.set(extra.payload, "execution_identity", { unit_id: randomUUID() });
    const missing = structuredClone(template); Reflect.deleteProperty(missing.payload, "segment_accepted");
    const accepted = structuredClone(template); Reflect.set(accepted.payload, "segment_accepted", true);
    for (const invalid of [extra, missing, accepted]) expect(createValidator(TitrationRefillRecordSchema)(invalid).valid).toBe(false);
    const badHash = structuredClone(template); Reflect.set(badHash.payload.binding, "project_hash", "f".repeat(64));
    for (const invalid of [rehashVisionWindowRecord(extra), rehashVisionWindowRecord(missing), rehashVisionWindowRecord(accepted), Buffer.from(`${JSON.stringify(badHash)}\n`)]) {
      const replay = replayVisionObservation(env, env.seed.bytes);
      expect(() => replay.consumeLine(invalid, env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
      expect(replay.readTitrationRefill(env.request.request_id)).toBeNull();
    }
    const edits: ((record: typeof template) => void)[] = [
      record => { Reflect.set(record.payload, "window_commit_id", randomUUID()); },
      record => { Reflect.set(record, "service_instance_id", randomUUID()); },
      record => { Reflect.set(record.payload.request, "service_instance_id", randomUUID()); },
      record => { Reflect.set(record.payload.request, "volume_ml", 0.0004); },
      record => { Reflect.set(record.correlation, "logical_operation_id", randomUUID()); },
      record => { Reflect.set(record.payload, "input_event_ids", [randomUUID()]); },
      record => { Reflect.set(record.payload, "settlement_keys", [titrationRefillSettlementKey(randomUUID())]); },
      record => { Reflect.set(record.payload.binding, "connection_id", randomUUID()); },
      record => { Reflect.set(record.payload, "expected_device_version", record.payload.expected_device_version + 1); },
      record => { Reflect.set(record.payload, "expected_inventory_version", record.payload.expected_inventory_version + 1); },
      record => { Reflect.set(segmentParent({ task: record.payload.changes[0].replacement }).transfer_progress!, "selected_steps", "199983"); },
      record => { Reflect.set(record.payload.changes[0].replacement.value.budgets[0]!, "used_steps", "5"); },
    ];
    for (const edit of edits) {
      const altered = structuredClone(template); edit(altered);
      expect(createValidator(TitrationRefillRecordSchema)(altered).valid).toBe(true);
      const replay = replayVisionObservation(env, env.seed.bytes), task = replay.readTask(env.request.task_id), device = replay.readDevice(env.seed.device_id);
      expect(() => replay.consumeLine(rehashVisionWindowRecord(altered), env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
      expect(replay.readTask(env.request.task_id)).toEqual(task); expect(replay.readDevice(env.seed.device_id)).toEqual(device);
      expect(replay.readTitrationRefill(env.request.request_id)).toBeNull();
      expect(replay.readLatestVisionWindow(env.request.task_id)).toEqual(env.window);
    }
    expect(env.writer.readTitrationRefill(env.request.request_id)).toEqual(saved);
  });

  it("Ledger fork深复制历史与请求结算索引，发布副本不影响原前缀", () => {
    const env = runtime, saved = originalRefill(), replay = replayVisionObservation(env, env.seed.bytes);
    const state = SimulationJournalReplay.claimRecoveryState(replay.sealForRecovery(), 1, replay.status().last_verified_boundary, randomUUID()).business;
    const copy = state.fork(), prepared = copy.prepare(snapshotBusinessCommit(saved.draft, true));
    expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Prepared refill fork required.");
    prepared.publish(saved.receipt);
    expect(copy.readTitrationRefill(env.request.request_id)).toEqual(saved);
    expect(copy.fork().readTitrationRefill(env.request.request_id)).toEqual(saved);
    expect(state.readTitrationRefill(env.request.request_id)).toBeNull();
    expect(state.readTask(env.request.task_id)).toEqual(replay.readTask(env.request.task_id));
    expect(copy.readTask(env.request.task_id)).toEqual(saved.draft.changes[0].replacement);
    const historical = copy.fork().readTitrationRefill(env.request.request_id)!;
    Reflect.set(historical.receipt, "event_id", randomUUID());
    expect(copy.readTitrationRefill(env.request.request_id)).toEqual(saved);
  });

  it("正式恢复保留补取处理记录和累计用量，新服务及旧连接均不能重解释旧请求", async () => {
    const env = runtime, source = replayVisionObservation(env, env.files.bytes, 2), before = source.readTask(env.request.task_id)!;
    const saved = source.readTitrationRefill(env.request.request_id), files = new MemoryJournalFiles(), segment = randomUUID();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, storage_epoch: 2,
      last_durable_boundary: source.status().last_verified_boundary, service_instance_id: randomUUID(), segment_id: segment,
      enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
    const identity = refillWriteInput(env);
    expect((await writer.startTitrationRefill(env.session, env.binding_id, identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.commit(originalRefill().draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes.length).toBe(0);
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(before.value.updated_at)) + 10000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(before.entity_id)!, device = writer.readDevice(env.seed.device_id)!, bytes = Buffer.from(files.bytes);
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: before.value.budgets,
      progress: { ...before.value.progress, dose_epoch: null }, inflight_unit: null });
    expect(task.value.budgets[0]).toMatchObject({ used_steps: "4", reserved_steps: "0" });
    expect(writer.readTitrationRefill(env.request.request_id)).toEqual(saved);
    expect(writer.readLatestVisionWindow(before.entity_id)).toEqual(source.readLatestVisionWindow(before.entity_id));
    expect((await writer.startTitrationRefill(env.session, env.binding_id, identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.reserveTitrationSegment(env.session, env.binding_id,
      segmentWriteInput({ ...segmentExecutionRequest(env.window), request: env.request }, Date.now() + 10000))).status).toBe(WriteStatus.Rejected);
    expect(files.bytes).toEqual(bytes);
    const replay = replayVisionObservation(env, env.files.bytes, 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readTask(before.entity_id)).toEqual(task); expect(replay.readDevice(env.seed.device_id)).toEqual(device);
    expect(replay.readTitrationRefill(env.request.request_id)).toEqual(saved);
    for (const inventory_id of env.inventory_ids) {
      expect(writer.readInventory(inventory_id)).toEqual(source.readInventory(inventory_id));
      expect(replay.readInventory(inventory_id)).toEqual(writer.readInventory(inventory_id));
    }
  });
});
