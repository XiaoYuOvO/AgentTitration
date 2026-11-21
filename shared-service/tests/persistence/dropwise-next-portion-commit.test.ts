import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { DropwiseLifecycleOperation, DropwiseNextPortionDraftSchema } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseNextPortionDraft } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationPumpEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPumpEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { DropwiseDispensePumpContext, DropwiseIntervalDecisionKind } from "../../src/application/tasks/transfer/dropwise-dispense-pump-context.js";
import { DropwiseDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { DropwiseNextPortionContext } from "../../src/application/tasks/transfer/dropwise-next-portion-context.js";
import { dropwiseDispensePumpPolicy } from "../../src/application/tasks/primitives/pump-execution-policy.js";
import { pumpEffectDraft } from "../../src/application/tasks/primitives/pump-effect-draft.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwiseNextPortionRuntime as setup, dropwiseParent as parent, nextPortionCandidate as candidate } from "../fixtures/dropwise-next-portion.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(DropwiseNextPortionDraftSchema, true), validPump = createValidator(SimulationPumpEffectDraftSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Runtime, bytes = env.files.bytes, before = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, draft: DropwiseNextPortionDraft | SimulationPumpEffectDraft) {
  const before = views(env), source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function prepareNext(env: Runtime, elapsed = 1) {
  const draft = candidate(env.current()); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); await env.prepareSecond(elapsed); return draft;
}
function expectSecond(env: Runtime, old: string, success_ms: number) {
  const task = env.current().task;
  expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "4", reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense,
    portion_index: 1, portion_steps: "2", portion_delivered_steps: "2", delivered_steps: "4", pending_unit_id: null,
    transfer_progress: { stage: TransferStage.LiftAfter, selected_steps: "2", confirmed_steps: "2", pending_unit_id: null } } });
  expect(parent({ task }).deadline_at).toBe(new Date(success_ms + task.value.snapshot.actions.dropwise_interval_ms).toISOString());
  expect(parent({ task }).deadline_at).not.toBe(old);
}

describe("滴加下一份闭合提交和真实排液门控", () => {
  it("真实复用第二份：deadline-1零预留零发送，同一泵执行器恰好到期成功且不重计", async () => {
    const env = await setup();
    try {
      const interval = views(env), deadline_at = parent(interval).deadline_at!, deadline = Date.parse(deadline_at);
      const draft = await prepareNext(env);
      expect(draft.payload).toMatchObject({ operation: DropwiseLifecycleOperation.PrepareNextPortion, action_result: null,
        parent_node_id: parent(interval).node_id, device_id: interval.device.entity_id, expected_device_version: interval.device.version });
      expect(draft.payload).not.toHaveProperty("transfer_node_id"); expect(draft.payload).not.toHaveProperty("clean_node_id");
      expect(draft.changes).toHaveLength(1); expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]);
      for (const field of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(draft.correlation).not.toHaveProperty(field);
      const before = views(env); expect(parent(before)).toMatchObject({ stage: DropwiseStage.Dispense, deadline_at, delivered_steps: "2", portion_delivered_steps: "0" });
      expect(before.task.value.budgets[0]).toMatchObject({ used_steps: "2", reserved_steps: "2" });
      await env.ping(); env.setNow(deadline - 1);
      const actor = new DropwiseDispensePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit"), commit = vi.spyOn(env.writer, "commit"), bytes = Buffer.from(env.files.bytes);
      expect(DropwiseDispensePumpContext.inspectInterval(env.current())).toEqual({ kind: DropwiseIntervalDecisionKind.Waiting, deadline_at, remaining_ms: 1 });
      expect(await actor.execute(env.request())).toMatchObject({ status: WaterPumpExecutionStatus.Rejected, code: PumpContextErrorCode.PreconditionFailed });
      expect(actor.status().blocked).toBe(false); expect(commit).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
      expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      env.setNow(deadline);
      expect(DropwiseDispensePumpContext.inspectInterval(env.current())).toEqual({ kind: DropwiseIntervalDecisionKind.Ready });
      const request = env.request(); expect((await actor.execute(request)).status).toBe(WaterPumpExecutionStatus.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expectSecond(env, deadline_at, deadline);
      expect(views(env).inventories).toEqual(before.inventories);
      const reserved = records(env).find(record => record.payload.commit_id === request.reserve_commit_id);
      expect(reserved.event_type).toBe(JournalEventType.EffectCommitted);
      expect(records(env).filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted
        && record.payload.operation === DropwiseLifecycleOperation.PrepareNextPortion)).toHaveLength(1);
      expect(reserved.payload.changes[0].replacement.value.progress.deadline_at).toBe(deadline_at);
      expect(reserved.payload.changes[0].replacement.value.inflight_unit.next_progress.deadline_at).toBeNull();
      const after = views(env), settledBytes = Buffer.from(env.files.bytes);
      expect((await actor.execute(request)).status).toBe(WaterPumpExecutionStatus.Rejected);
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(settledBytes); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("真实首份恰好排空后补取，来源定位/切阀/吸液/抬针及目标耗时抵扣原期限", async () => {
    const env = await setup(true);
    try {
      const before = views(env), deadline_at = parent(before).deadline_at!, deadline = Date.parse(deadline_at);
      expect(before.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      const draft = candidate(env.current()); expect(draft.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.Source, batch_index: 1, deadline_at });
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      await env.prepareSecond(Math.ceil(before.task.value.snapshot.actions.dropwise_interval_ms / 3));
      const pumpBefore = views(env); expect(env.current().now_ms).toBeGreaterThan(deadline);
      expect(parent(pumpBefore)).toMatchObject({ deadline_at, batch_index: 1, delivered_steps: "2", portion_delivered_steps: "0" });
      expect(pumpBefore.task.value.budgets[0]).toMatchObject({ used_steps: "2", reserved_steps: "2" });
      expect(pumpBefore.inventories).not.toEqual(before.inventories);
      const carried = records(env).filter(record => record.payload.changes?.[0]?.replacement?.value?.progress?.portion_index === 1);
      expect(carried.length).toBeGreaterThan(8);
      for (const record of carried) {
        const value = record.payload.changes[0].replacement.value;
        expect(value.progress.deadline_at).toBe(deadline_at);
        if (value.inflight_unit) expect(value.inflight_unit.next_progress.deadline_at).toBe(deadline_at);
      }
      expect(DropwiseDispensePumpContext.inspectInterval(env.current())).toEqual({ kind: DropwiseIntervalDecisionKind.Ready });
      await env.ping(); const success_ms = env.current().now_ms;
      expect((await new DropwiseDispensePumpExecutor(env.options).execute(env.request())).status).toBe(WaterPumpExecutionStatus.Succeeded);
      expectSecond(env, deadline_at, success_ms); expect(views(env).inventories).toEqual(pumpBefore.inventories); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保留Interval及预算，首次发布后旧候选拒绝、原身份回执幂等", async () => {
    const env = await setup(), entered = gate(), released = gate();
    const before = views(env), draft = candidate(env.current()), stale = candidate(env.current()), submit = vi.spyOn(env.port, "submit");
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(draft);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Next portion did not reach sync."); })]);
      const queued = env.writer.commit(stale); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      const first = await pending; expect(first.status).toBe(WriteStatus.Durable);
      expect((await queued).status).toBe(WriteStatus.Rejected); const after = views(env), bytes = Buffer.from(env.files.bytes);
      expect(parent(after)).toMatchObject({ stage: DropwiseStage.Target, deadline_at: parent(before).deadline_at, delivered_steps: "2", portion_delivered_steps: "0" });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      if (first.status !== WriteStatus.Durable) throw new Error("Durable required.");
      expect(await env.writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt });
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it("期限、路径、批次、计量、预算、依赖和设备版本篡改在私存及合法哈希重放拒绝", async () => {
    const env = await setup();
    try {
      const draft = candidate(env.current()), before = views(env), bytes = Buffer.from(env.files.bytes);
      const progress = (copy: DropwiseNextPortionDraft) => parent({ task: copy.changes[0].replacement });
      const edits = [
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "deadline_at", new Date(Date.parse(progress(copy).deadline_at!) + 1000).toISOString()),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "stage", DropwiseStage.Source),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "batch_index", 1),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "portion_index", 2),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "portion_delivered_steps", "1"),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy), "delivered_steps", "3"),
        (copy: DropwiseNextPortionDraft) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "1"),
        (copy: DropwiseNextPortionDraft) => Reflect.set(progress(copy).dependency_versions, "liquid_path_version", 999),
        (copy: DropwiseNextPortionDraft) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1),
      ];
      for (const edit of edits) {
        await env.ping(); const unchanged = Buffer.from(env.files.bytes), forged = structuredClone(draft); edit(forged); expect(validDraft(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(unchanged); rejectReplay(env, forged);
      }
      expect(env.files.bytes.byteLength).toBeGreaterThanOrEqual(bytes.byteLength);
      const input = env.current(); Reflect.set(parent(input), "deadline_at", new Date(Date.parse(parent(input).deadline_at!) + 1000).toISOString());
      const forged = candidate(input); expect(validDraft(forged).valid).toBe(true);
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); rejectReplay(env, forged);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("早到raw泵预留不能凭合法结构绕过门控，私存及合法哈希重放都拒绝", async () => {
    const env = await setup();
    try {
      await prepareNext(env); const input = env.current(), deadline = Date.parse(parent(input).deadline_at!), execution_identity = { unit_id: randomUUID(), operation_id: randomUUID() };
      const reservation = dropwiseDispensePumpPolicy.createReservation({ ...input, now_ms: deadline, execution_identity });
      const good = pumpEffectDraft(reservation.reservation, randomUUID(), { task_id: input.task.entity_id, action_id: parent(input).action_id,
        unit_id: execution_identity.unit_id, operation_id: execution_identity.operation_id }, deadline);
      const forged = structuredClone(good); Reflect.set(forged.payload, "now_ms", deadline - 1);
      Reflect.set(forged.changes[0].replacement.value, "updated_at", new Date(deadline - 1).toISOString());
      expect(validPump(forged).valid).toBe(true); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); rejectReplay(env, forged);
    } finally { await env.port.close(); }
  }, 60000);
  it("下一份同步故障冻结原Interval、期限、预算、设备与库存", async () => {
    const env = await setup();
    try {
      const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected next portion sync fault.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate(env.current()))).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect((await env.writer.commit(candidate(env.current()))).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("正式恢复保留期限和预算，旧候选不放行；已发布同内容回执绑定恢复epoch（已发布=%s）", async published => {
    const env = await setup();
    try {
      const draft = candidate(env.current()), first = published ? await env.writer.commit(draft) : null;
      if (first) expect(first.status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, bytes = Buffer.from(files.bytes);
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: before.task.value.progress, budgets: before.task.value.budgets });
      expect(parent({ task }).deadline_at).toBe(parent(before).deadline_at);
      if (first?.status === WriteStatus.Durable) expect(await writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted,
        receipt: { ...first.receipt, storage_epoch: writer.status().storage_epoch } });
      else expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
      expect((await writer.commit({ ...draft, commit_id: randomUUID(), correlation: { ...draft.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(() => DropwiseNextPortionContext.create({ task, device, now_ms: env.options.now() })).toThrow();
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    } finally { await env.port.close(); }
  }, 60000);
  it("暂停/恢复的读取边界保留期限，暂停即使到期也拒绝，恢复Running仍等待原期限", async () => {
    const env = await setup();
    try {
      await prepareNext(env); const before = views(env), input = env.current(), deadline_at = parent(input).deadline_at!, deadline = Date.parse(deadline_at);
      const paused = structuredClone(input); Reflect.set(paused.task.value, "status", TaskStatus.Paused);
      Reflect.set(paused.task.value, "pause", { pause_id: randomUUID(), action_id: parent(input).action_id, reason: PauseReason.ManualPause, locked: false,
        required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] });
      expect(parent(paused).deadline_at).toBe(deadline_at);
      expect(() => DropwiseDispensePumpContext.inspectInterval({ ...paused, now_ms: deadline })).toThrow();
      const resumed = structuredClone(paused); Reflect.set(resumed.task.value, "status", TaskStatus.Running); Reflect.set(resumed.task.value, "pause", null);
      expect(DropwiseDispensePumpContext.inspectInterval({ ...resumed, now_ms: deadline - 1 })).toEqual({ kind: DropwiseIntervalDecisionKind.Waiting, deadline_at, remaining_ms: 1 });
      const submit = vi.spyOn(env.port, "submit"), bytes = Buffer.from(env.files.bytes); env.setNow(deadline - 1);
      expect((await new DropwiseDispensePumpExecutor(env.options).execute(env.request())).status).toBe(WaterPumpExecutionStatus.Rejected);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
