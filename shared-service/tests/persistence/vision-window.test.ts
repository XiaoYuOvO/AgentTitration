import { journalRecords } from "../fixtures/journal-records.js";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { SavedVisionReady } from "../../../contracts/src/vision-ready-observation.js";
import type { SimulationBusinessEntity } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionWindowDraftSchema, VisionWindowRecordSchema } from "../../../contracts/src/vision-window-commit.js";
import * as windowApplication from "../../src/application/tasks/core/prepare-vision-window.js";
import { prepareVisionWindowCommit } from "../../src/application/tasks/core/prepare-vision-window.js";
import { TitrationVisionSession } from "../../src/application/tasks/titration/titration-vision-session.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { JournalReplayStatus, SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { TitrationSegmentLedger } from "../../src/infrastructure/persistence/titration-segment-ledger.js";
import { TitrationVisionState } from "../../src/infrastructure/persistence/vision-ready-ledger.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createJournalPublication } from "../fixtures/journal-publication.js";
import { visionBindingId, visionParent } from "../fixtures/titration-vision.js";
import { createVisionObservationSession, replayVisionObservation, restoreVisionObservationJournal, visionObservationDraft,
  visionObservationGate, visionObservationViews, visionReadyObservationRuntime } from "../fixtures/vision-ready-observation.js";
import type { VisionObservationJournal } from "../fixtures/vision-ready-observation.js";
import { recordVisionWindowReady, rehashVisionWindowRecord, restoreVisionWindowFixture, visionWindowBlockingFact,
  visionWindowIdentity, visionWindowRecord } from "../fixtures/vision-window.js";

type Runtime = Awaited<ReturnType<typeof visionReadyObservationRuntime>> & { saved: SavedVisionReady };
const runtimes: Runtime[] = [];
async function setup() { return restoreVisionWindowFixture(runtimes[0]!.seed); }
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

describe("首次视觉窗口持久化", () => {
  beforeAll(async () => {
    for (const completed of [false, true]) {
      const env = await visionReadyObservationRuntime(completed);
      const result = await env.writer.recordVisionReady(env.session, visionBindingId);
      if (result.status !== WriteStatus.Durable) throw new Error("Durable Worker vision readiness required.");
      const saved = env.writer.readVisionReady(visionBindingId);
      if (!saved) throw new Error("Published Worker vision readiness required.");
      runtimes.push({ ...env, saved });
    }
  }, 120000);

  it.each([false, true])("真实Worker两入口发布首次窗口，整链重放、幂等及历史副本隔离（完整取液=%s）", async completed => {
    const env = runtimes[Number(completed)]!, before = visionObservationViews(env), identity = visionWindowIdentity();
    const candidate = prepareVisionWindowCommit(env.current(), env.saved, identity), boundary = env.writer.status().last_durable_boundary!;
    const calls = env.files.calls.length, parent = visionParent(env.current());
    expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(parent).toMatchObject({ stage: TitrationStage.Vision, dose_epoch: null, transfer_progress: { stage: TransferStage.Done } });
    expect(env.ready.binding.service_instance_id).toBe(env.service_instance_id);
    expect(env.writer.readVisionWindow(identity.commit_id)).toBeNull();
    expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull();
    const result = await env.writer.openVisionWindow(env.session, visionBindingId, identity);
    if (result.status !== WriteStatus.Durable) throw new Error("Durable first vision window required.");
    const saved = { commit: candidate, receipt: result.receipt }, bytes = Buffer.from(env.files.bytes);
    expect(result.receipt.record_seq).toBe(boundary.record_seq + 1); expect(Object.isFrozen(result.receipt)).toBe(true);
    expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    expect(visionObservationViews(env)).toEqual({ ...before, task: candidate.changes[0].replacement });
    expect(env.writer.readVisionWindow(identity.commit_id)).toEqual(saved);
    expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    const record: unknown = journalRecords(env.files.bytes).at(-1)!;
    expect(createValidator(VisionWindowRecordSchema)(record).valid).toBe(true);
    expect(record).toMatchObject({ event_type: JournalEventType.VisionContextCommitted, service_instance_id: env.service_instance_id,
      correlation: candidate.correlation, payload: { ...candidate.payload, input_event_ids: [env.saved.receipt.event_id],
        settlement_keys: candidate.settlement_keys, changes: candidate.changes } });
    expect(await env.writer.openVisionWindow(env.session, visionBindingId, identity)).toEqual({ status: WriteStatus.AlreadyCommitted,
      commit_id: identity.commit_id, receipt: result.receipt });
    for (const changed of [{ ...identity, operation_id: randomUUID() }, { ...identity, dose_epoch: randomUUID() },
      { ...identity, now_ms: identity.now_ms + 1 }, { ...identity, commit_id: randomUUID() }])
      expect((await env.writer.openVisionWindow(env.session, visionBindingId, changed)).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    const copy = env.writer.readVisionWindow(identity.commit_id)!, latest = env.writer.readLatestVisionWindow(before.task.entity_id)!;
    expect(copy.commit).not.toBe(latest.commit); Reflect.set(copy.commit.payload.binding, "project_hash", "f".repeat(64));
    Reflect.set(copy.receipt, "event_id", randomUUID()); Reflect.set(latest.commit.changes[0].replacement.value, "task_version", 1);
    expect(env.writer.readVisionWindow(identity.commit_id)).toEqual(saved); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    const replay = expectReplay(env), replayCopy = replay.readLatestVisionWindow(before.task.entity_id)!;
    Reflect.set(replayCopy.commit.payload, "dose_epoch", randomUUID()); Reflect.set(replayCopy.receipt, "record_seq", 1);
    expect(replay.readVisionWindow(identity.commit_id)).toEqual(saved); expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    env.session.release(visionBindingId);
    expect((await env.writer.openVisionWindow(env.session, visionBindingId, identity)).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(env.saved);
  });

  it("通用commit、rawDTO、伪造原型和普通同名状态不能代替真实会话私有状态", async () => {
    const env = await setup(), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    const candidate = prepareVisionWindowCommit(env.current(), env.saved, env.identity);
    expect(createValidator(VisionWindowDraftSchema)(candidate).valid).toBe(true);
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
    const forged = Object.setPrototypeOf({ status: () => ({ binding: env.ready.binding }), ready: () => env.ready }, TitrationVisionSession.prototype);
    expect(forged instanceof TitrationVisionSession).toBe(true);
    expect(() => TitrationVisionSession.prototype.status.call(forged as unknown as TitrationVisionSession)).toThrow(TypeError);
    const idle = createVisionObservationSession(env);
    Reflect.set(idle.session, "status", () => ({ binding: env.ready.binding })); Reflect.set(idle.session, "ready", () => env.ready);
    for (const session of [candidate, env.ready, forged, idle.session])
      expect((await env.writer.openVisionWindow(session as TitrationVisionSession, visionBindingId, env.identity)).status).toBe(WriteStatus.Rejected);
    const wrong = createVisionObservationSession(env, randomUUID(), {}, () => env.current(), randomUUID());
    await wrong.session.prepare(wrong.request);
    expect((await env.writer.openVisionWindow(wrong.session, wrong.request.binding_id, env.identity)).status).toBe(WriteStatus.Rejected);
    wrong.session.release(wrong.request.binding_id);
    env.vision.disconnect(); Reflect.set(env.session, "ready", () => env.ready);
    expect((await env.writer.openVisionWindow(env.session, visionBindingId, env.identity)).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
    expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull(); env.session.release(visionBindingId);
  });

  it("缺少持久化状态事实、旧绑定和已改变实体的真实会话均拒绝", async () => {
    const env = await restoreVisionObservationJournal(runtimes[0]!.seed), observation = createVisionObservationSession(env);
    await observation.session.prepare(observation.request);
    const identity = visionWindowIdentity(), bytes = Buffer.from(env.files.bytes);
    expect((await env.writer.openVisionWindow(observation.session, visionBindingId, identity)).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(bytes);
    expect((await env.writer.recordVisionReady(observation.session, visionBindingId)).status).toBe(WriteStatus.Durable);
    const old = env.writer.readVisionReady(visionBindingId), next = await recordVisionWindowReady(env, randomUUID());
    const currentBytes = Buffer.from(env.files.bytes), before = visionObservationViews(env);
    expect((await env.writer.openVisionWindow(observation.session, visionBindingId, identity)).status).toBe(WriteStatus.Rejected);
    const changed = { ...env.current(), device: { ...before.device, version: before.device.version + 1 } };
    const stale = createVisionObservationSession(env, next.request.binding_id, {}, () => changed);
    await stale.session.prepare(stale.request);
    expect((await env.writer.openVisionWindow(stale.session, stale.request.binding_id, next.identity)).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readVisionReady(visionBindingId)).toEqual(old); expect(env.files.bytes).toEqual(currentBytes);
    expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull();
    observation.session.release(visionBindingId); next.session.release(next.request.binding_id); stale.session.release(stale.request.binding_id);
  });

  it("窗口在排队的就绪事实刷盘后读取该事实并发布一次", async () => {
    const env = await restoreVisionObservationJournal(runtimes[0]!.seed);
    const active = createVisionObservationSession(env, visionBindingId);
    await active.session.prepare(active.request);
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const prepare = vi.spyOn(windowApplication, "prepareVisionWindowCommit");
    const ready = env.writer.recordVisionReady(active.session, visionBindingId);
    try {
      await Promise.race([entered.promise, ready.then(() => { throw new Error("Ready observation did not reach sync."); })]);
      const identity = visionWindowIdentity(), queued = env.writer.openVisionWindow(active.session, visionBindingId, identity);
      expect(env.writer.readVisionReady(visionBindingId)).toBeNull();
      released.release();
      const observation = await ready, window = await queued;
      expect(observation.status).toBe(WriteStatus.Durable);
      expect(window.status).toBe(WriteStatus.Durable);
      if (observation.status !== WriteStatus.Durable) throw new Error("Durable observation required.");
      expect(env.writer.readVisionWindow(identity.commit_id)?.commit.input_event_ids).toEqual([observation.receipt.event_id]);
      expect(prepare).toHaveBeenCalledTimes(1);
      expectReplay(env);
      expect(prepare).toHaveBeenCalledTimes(1);
    } finally { prepare.mockRestore(); released.release(); await ready; active.session.release(visionBindingId); }
  });

  it("队列等待期间释放、断开或实体快照过期均在追加窗口前拒绝", async () => {
    type Active = ReturnType<typeof createVisionObservationSession>;
    const invalidations: ((active: Active, stale: () => void) => void)[] = [
      active => { active.session.release(visionBindingId); }, active => { active.vision.disconnect(); }, (_active, stale) => { stale(); },
    ];
    for (const invalidate of invalidations) {
      const env = await restoreVisionObservationJournal(runtimes[0]!.seed);
      let current = env.current();
      const active = createVisionObservationSession(env, visionBindingId, {}, () => current);
      await active.session.prepare(active.request);
      expect((await env.writer.recordVisionReady(active.session, visionBindingId)).status).toBe(WriteStatus.Durable);
      const before = visionObservationViews(env), entered = visionObservationGate(), released = visionObservationGate(), identity = visionWindowIdentity();
      const calls = env.files.calls.length;
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const blocker = env.writer.recordFact(visionWindowBlockingFact(env, runtimes[0]!.seed));
      let queued: ReturnType<AuthoritativeJournalStore["openVisionWindow"]> | undefined;
      try {
        await Promise.race([entered.promise, blocker.then(() => { throw new Error("Queue blocker did not reach sync."); })]);
        queued = env.writer.openVisionWindow(active.session, visionBindingId, identity);
        invalidate(active, () => { current = { ...current, task: { ...current.task, version: current.task.version + 1 } }; });
        released.release(); expect((await blocker).status).toBe(WriteStatus.Durable);
        expect((await queued).status).toBe(WriteStatus.Rejected);
        expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
        expect(env.writer.readVisionWindow(identity.commit_id)).toBeNull(); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull();
        expect(visionObservationViews(env)).toEqual(before); expectReplay(env);
      } finally { released.release(); await blocker; if (queued) await queued; active.session.release(visionBindingId); }
    }
  });

  it.each([false, true])("视觉窗口在换段发布期间失去会话，只写入换段事实（断连=%s）", async disconnect => {
    const { seed } = runtimes[0]!, entered = visionObservationGate(), released = visionObservationGate();
    let now = Date.parse(JSON.parse(seed.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).recorded_at);
    const nextSegment = randomUUID(), { generation } = createJournalPublication(nextSegment, "journal/segments/next.jsonl");
    const env = await restoreVisionObservationJournal(seed, { recorded_at: () => new Date(now).toISOString(), rollover: async source => {
      entered.release(); await released.promise;
      env.files.bytes = Buffer.alloc(0);
      return { handle: source.handle, segment_id: nextSegment, generation };
    } });
    const active = await recordVisionWindowReady(env), before = visionObservationViews(env);
    const boundary = env.writer.status().last_durable_boundary!;
    now += 86400000;
    const pending = env.writer.openVisionWindow(active.session, visionBindingId, active.identity);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("窗口未触发换段。"); })]);
      if (disconnect) active.vision.disconnect(); else active.session.release(visionBindingId);
      released.release();
      expect((await pending).status).toBe(WriteStatus.Rejected);
      expect(env.codec.verifyLine(env.files.bytes, boundary)).toMatchObject({ event_type: JournalEventType.SegmentPublished, segment_id: nextSegment });
      expect(visionObservationViews(env)).toEqual(before);
      expect(env.writer.readVisionWindow(active.identity.commit_id)).toBeNull();
    } finally { released.release(); await pending; active.session.release(visionBindingId); }
  });

  it("同步成功前任务、窗口索引和持久边界均未发布", async () => {
    const env = await setup(), before = visionObservationViews(env), status = env.writer.status();
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.openVisionWindow(env.session, visionBindingId, env.identity);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Window did not reach sync."); })]);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readVisionWindow(env.identity.commit_id)).toBeNull();
      expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull();
      expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
      expect(env.writer.status().durable_offset).toBe(status.durable_offset);
      released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(env.writer.readLatestVisionWindow(before.task.entity_id)?.commit.payload.dose_epoch).toBe(env.identity.dose_epoch);
      expectReplay(env);
    } finally { released.release(); await pending; env.session.release(visionBindingId); }
  });

  it("同步失败保持原任务、空窗口和旧边界并阻塞后续写入", async () => {
    const env = await setup(), before = visionObservationViews(env), status = env.writer.status();
    env.files.syncFault = { operation: "sync", phase: "flush", code: "window_sync_fault", platform_code: null,
      message: "Injected window sync failure.", write_outcome: WriteOutcome.Uncertain };
    const failed = await env.writer.openVisionWindow(env.session, visionBindingId, env.identity);
    expect(failed).toMatchObject({ status: WriteStatus.StorageFault, phase: "sync", code: "window_sync_fault",
      last_durable_boundary: status.last_durable_boundary, storage_epoch: status.storage_epoch + 1 });
    expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readVisionWindow(env.identity.commit_id)).toBeNull();
    expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toBeNull(); expect(env.writer.readVisionReady(visionBindingId)).toEqual(env.saved);
    expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
    expect(env.writer.status().durable_offset).toBe(status.durable_offset);
    const bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
    expect(await env.writer.openVisionWindow(env.session, visionBindingId, env.identity)).toBe(failed);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
    const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
    expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readLatestVisionWindow(before.task.entity_id)).toBeNull();
    env.session.release(visionBindingId);
  });

  it("合法Schema及重算哈希的窗口、预算、绑定、事实关联和替换值篡改在重放拒绝", async () => {
    const env = await setup(), before = visionObservationViews(env), draft = prepareVisionWindowCommit(env.current(), env.saved, env.identity);
    const template = visionWindowRecord(env, draft), boundary = env.writer.status().last_durable_boundary;
    const source = replayVisionObservation(env), business = SimulationJournalReplay.takeRecoveryState(source.finalizeForRecovery(), 1, boundary, randomUUID()).business;
    expect(business.prepare(snapshotBusinessCommit(draft, true)).status).toBe(BusinessCommitPreparationStatus.Ready);
    const changed = structuredClone(draft); Reflect.set(changed.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1");
    expect(createValidator(VisionWindowDraftSchema)(changed).valid).toBe(true);
    expect(business.prepare(snapshotBusinessCommit(changed, true)).status).toBe(WriteStatus.Rejected);
    const edits: ((record: typeof template) => void)[] = [
      record => { Reflect.set(record, "service_instance_id", randomUUID()); },
      record => { Reflect.set(record.correlation, "action_id", randomUUID()); },
      record => { Reflect.set(record.payload, "dose_epoch", randomUUID()); },
      record => { Reflect.set(record.payload.changes[0].replacement.value.budgets[0]!, "reserved_steps", "1"); },
      record => { Reflect.set(record.payload.binding, "connection_id", randomUUID()); },
      record => { Reflect.set(record.payload, "ready_event_id", randomUUID()); },
      record => { Reflect.set(record.payload, "input_event_ids", [randomUUID()]); },
      record => { const progress = record.payload.changes[0].replacement.value.progress!; Reflect.set(progress, "node_index", progress.node_index + 1); },
      record => { Reflect.set(record.payload.changes[0], "expected_version", before.task.version + 1); },
    ];
    for (const edit of edits) {
      const record = structuredClone(template); edit(record); const line = rehashVisionWindowRecord(record);
      expect(createValidator(VisionWindowRecordSchema)(record).valid).toBe(true);
      const replay = replayVisionObservation(env);
      expect(() => replay.consumeLine(line, env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
      expect(replay.readVisionWindow(env.identity.commit_id)).toBeNull(); expect(replay.readLatestVisionWindow(before.task.entity_id)).toBeNull();
      expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readDevice(before.device.entity_id)).toEqual(before.device);
    }
    expect(visionObservationViews(env)).toEqual(before); env.session.release(visionBindingId);
  });

  it("持久化状态只接受latest Ready，每binding结算一次、nonce唯一，fork复制窗口索引", async () => {
    const env = await setup(), input = env.current(), first = prepareVisionWindowCommit(input, env.saved, env.identity);
    const entities = new Map<string, SimulationBusinessEntity>([[`task/${input.task.entity_id}`, input.task], [`device/${input.device.entity_id}`, input.device]]);
    const ledger = new TitrationVisionState(), segments = new TitrationSegmentLedger();
    expect(ledger.matchesWindow(entities, segments, () => null, first)).toBe(false);
    ledger.replay(entities, { event_type: JournalEventType.VisionReadyObserved, ...visionObservationDraft(env.ready) }, env.saved.receipt, env.service_instance_id);
    expect(ledger.matchesWindow(entities, segments, () => null, first)).toBe(true);
    const next = await recordVisionWindowReady(env, randomUUID()), candidate = prepareVisionWindowCommit(input, next.saved, next.identity);
    ledger.replay(entities, { event_type: JournalEventType.VisionReadyObserved, ...visionObservationDraft(next.ready) }, next.saved.receipt, env.service_instance_id);
    expect(ledger.matchesWindow(entities, segments, () => null, first)).toBe(false); expect(ledger.matchesWindow(entities, segments, () => null, candidate)).toBe(true);
    const opened = await env.writer.openVisionWindow(next.session, next.request.binding_id, next.identity);
    if (opened.status !== WriteStatus.Durable) throw new Error("Durable latest window required.");
    ledger.rememberWindow(candidate, opened.receipt);
    const reopened = prepareVisionWindowCommit(input, next.saved, visionWindowIdentity());
    expect(ledger.matchesWindow(entities, segments, () => null, reopened)).toBe(false);
    const fork = ledger.fork(), saved = env.writer.readVisionWindow(next.identity.commit_id);
    expect(fork.readWindow(next.identity.commit_id)).toEqual(saved); expect(fork.readLatestWindow(input.task.entity_id)).toEqual(saved);
    expect(fork.has(candidate.settlement_keys[0])).toBe(true);
    const copy = fork.readLatestWindow(input.task.entity_id)!; Reflect.set(copy.commit.payload.binding, "task_version", 1);
    expect(fork.readWindow(next.identity.commit_id)).toEqual(saved); expect(ledger.readWindow(next.identity.commit_id)).toEqual(saved);
    const epochLedger = new TitrationVisionState(); epochLedger.rememberWindow(candidate, opened.receipt);
    epochLedger.replay(entities, { event_type: JournalEventType.VisionReadyObserved, ...visionObservationDraft(env.ready) }, env.saved.receipt, env.service_instance_id);
    expect(epochLedger.matchesWindow(entities, segments, () => null, first)).toBe(true);
    const reused = prepareVisionWindowCommit(input, env.saved, { ...env.identity, dose_epoch: next.identity.dose_epoch });
    expect(epochLedger.matchesWindow(entities, segments, () => null, reused)).toBe(false);
    expect(epochLedger.fork().matchesWindow(entities, segments, () => null, reused)).toBe(false);
    env.session.release(visionBindingId); next.session.release(next.request.binding_id);
  });

  it("正式恢复关闭旧dose_epoch、保留预算及历史，恢复门与新服务拒绝旧会话和旧候选", async () => {
    const env = await setup(), candidate = prepareVisionWindowCommit(env.current(), env.saved, env.identity);
    expect((await env.writer.openVisionWindow(env.session, visionBindingId, env.identity)).status).toBe(WriteStatus.Durable);
    const before = visionObservationViews(env), source = replayVisionObservation(env, env.files.bytes, 2);
    const saved = source.readVisionWindow(env.identity.commit_id), ready = source.readVisionReady(visionBindingId);
    const files = new MemoryJournalFiles(), segment = randomUUID();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, storage_epoch: 2,
      last_durable_boundary: source.status().last_verified_boundary, service_instance_id: randomUUID(), segment_id: segment,
      enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect(writer.readVisionWindow(env.identity.commit_id)).toEqual(saved); expect(writer.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    expect((await writer.openVisionWindow(env.session, visionBindingId, env.identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.length).toBe(0);
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: 40000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
    if (!task || !device) throw new Error("Recovered entities required.");
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: before.task.value.budgets,
      inflight_unit: before.task.value.inflight_unit, progress: { ...before.task.value.progress, dose_epoch: null } });
    expect(() => prepareVisionWindowCommit({ task, device }, env.saved, visionWindowIdentity())).toThrow();
    expect((await writer.openVisionWindow(env.session, visionBindingId, env.identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.openVisionWindow(env.session, visionBindingId, visionWindowIdentity())).status).toBe(WriteStatus.Rejected);
    expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected);
    expect(writer.readVisionWindow(env.identity.commit_id)).toEqual(saved); expect(writer.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    expect(writer.readVisionReady(visionBindingId)).toEqual(ready); expect(files.bytes).toEqual(bytes);
    for (const inventory of before.inventories) {
      if (!inventory) throw new Error("Inventory required.");
      expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    }
    const copy = writer.readVisionWindow(env.identity.commit_id)!; Reflect.set(copy.receipt, "event_id", randomUUID());
    expect(writer.readVisionWindow(env.identity.commit_id)).toEqual(saved); expect(source.readVisionWindow(env.identity.commit_id)).toEqual(saved);
    const replay = replayVisionObservation(env, env.files.bytes, 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readTask(before.task.entity_id)).toEqual(task); expect(replay.readDevice(before.device.entity_id)).toEqual(device);
    expect(replay.readVisionWindow(env.identity.commit_id)).toEqual(saved); expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(saved);
    env.session.release(visionBindingId);
  });
});
