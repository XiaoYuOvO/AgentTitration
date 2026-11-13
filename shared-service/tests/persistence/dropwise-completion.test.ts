import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseCompletionCommitSchema, DropwiseCompletionRecordSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseCompletionCommit } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { completeDropwiseTaskCommit } from "../../src/application/tasks/dropwise-completion.js";
import { DropwiseCompletionContext } from "../../src/application/tasks/dropwise-completion-context.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { dropwiseCompletionRuntime as setup, completionIdentity } from "../fixtures/dropwise-completion.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validDraft = createValidator(DropwiseCompletionCommitSchema, true), validRecord = createValidator(DropwiseCompletionRecordSchema, true);
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function completion(env: Runtime) { const input = env.current(); return completeDropwiseTaskCommit(input, completionIdentity(input)); }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function assertViews(source: SimulationJournalReplay, current: ReturnType<typeof views>) {
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  assertViews(source, current); return source;
}
function encoded(env: Runtime, source: SimulationJournalReplay, draft: DropwiseCompletionCommit, event_id = draft.payload.completion_event_id) {
  const boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  return env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id, service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
}
function rejectReplay(env: Runtime, draft: DropwiseCompletionCommit, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, record = encoded(env, source, draft);
  expect(() => source.consumeLine(record.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary); assertViews(source, current);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("滴加父动作完成提交", () => {
  it.each([false, true])("真实Accepted检查后逐份排完10份，精确空或1/2nl余液零发送完成并完整重放（余液=%s）", async remainder => {
    const env = await setup(remainder);
    try {
      await env.pauseHeartbeat(); const before = views(env), draft = completion(env), submit = vi.spyOn(env.port, "submit");
      expect(env.input.task.value.status).toBe(TaskStatus.Accepted);
      expect(env.inspection.task.value).toMatchObject({ status: TaskStatus.Running, budgets: [{ used_steps: "0", reserved_steps: "0" }],
        progress: { stage: DropwiseStage.Target, portion_index: 0, portion_delivered_steps: "0", delivered_steps: "0" } });
      expect(env.portions.map(portion => portion.portion_index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(env.portions.at(-1)).toEqual({ portion_index: 9, selected_steps: "3", delivered_steps: "23" });
      expect(env.portions.reduce((sum, portion) => sum + BigInt(portion.selected_steps), 0n)).toBe(23n);
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3",
        delivered_steps: "23", total_steps: "23", deadline_at: null, transfer_progress: null, clean_progress: null });
      expect(before.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }]);
      expect(before.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual(remainder
        ? { numerator: "1", denominator: "2" } : { numerator: "0", denominator: "1" });
      const pumped = records(env).filter(record => record.event_type === JournalEventType.SendIntent && record.payload.command.operation === NativeOperation.PumpMove);
      expect(pumped).toHaveLength(10); expect(pumped.reduce((sum, record) => sum + record.payload.command.params.delta_steps, 0)).toBe(-23);
      expect(before.inventories).toEqual(env.initial_inventories); replay(env);
      const result = await env.writer.commit(draft); expect(result.status).toBe(WriteStatus.Durable);
      if (result.status !== WriteStatus.Durable) throw new Error("Completion required.");
      expect(result.receipt.event_id).toBe(draft.payload.completion_event_id);
      const after = views(env);
      expect(after.task.value).toMatchObject({ status: TaskStatus.Succeeded, finished_at: new Date(env.options.now()).toISOString(),
        progress: { action: ActionType.Dropwise, stage: DropwiseStage.Done, completed: true, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23" } });
      expect(after.task.version).toBe(before.task.version + 1); expect(after.device.version).toBe(before.device.version + 1);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      for (const key of ["syringe_contents", "last_source", "invalidated_by", "valve"] as const)
        expect(after.device.value.liquid_path[key]).toEqual(before.device.value.liquid_path[key]);
      expect(after.device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Dropwise, action_id: parent(before).action_id, event_id: result.receipt.event_id });
      expect(after.task.value.progress?.dependency_versions.sources).toEqual(parent(before).dependency_versions.sources);
      const saved = records(env).at(-1)!;
      expect(saved.event_type).toBe(JournalEventType.DropwiseLifecycleCommitted); expect(saved.event_id).toBe(saved.payload.completion_event_id);
      expect(saved.payload.operation).toBe(DropwiseLifecycleOperation.Complete); expect(validRecord(saved).valid).toBe(true);
      expect(saved.payload.action_result).toMatchObject({ progress: after.task.value.progress, evidence_ids: [saved.event_id] });
      expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("完成后交接下一Wait且日志保留完整Dropwise结果", async () => {
    const env = await setup(true, true);
    try {
      await env.pauseHeartbeat(); const before = views(env), draft = completion(env), submit = vi.spyOn(env.port, "submit");
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      const after = views(env);
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
      expect(records(env).at(-1)!.payload.action_result.progress).toMatchObject({ action: ActionType.Dropwise, completed: true, stage: DropwiseStage.Done,
        action_index: 0, portion_index: 9, portion_delivered_steps: "3", delivered_steps: "23" });
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("同步前两实体保持旧值，同步后原子发布、排队旧候选拒绝且同内容幂等", async () => {
    const env = await setup(), entered = gate(), released = gate();
    let pending: ReturnType<typeof env.writer.commit> | null = null;
    try {
      await env.pauseHeartbeat(); const before = views(env), first = completion(env), stale = completion(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const saving = env.writer.commit(first); pending = saving;
      await Promise.race([entered.promise, saving.then(result => { throw new Error(`Completion sync unavailable: ${JSON.stringify(result)}`); })]);
      const queued = env.writer.commit(stale); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      const result = await saving; expect(result.status).toBe(WriteStatus.Durable); expect((await queued).status).toBe(WriteStatus.Rejected);
      if (result.status !== WriteStatus.Durable) throw new Error("Durable completion required.");
      expect(env.current().task).toEqual(first.changes[0].replacement); expect(env.current().device).toEqual(first.changes[1].replacement);
      const after = views(env), bytes = Buffer.from(env.files.bytes);
      expect(await env.writer.commit(first)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: result.receipt });
      expect((await env.writer.commit({ ...first, commit_id: randomUUID(), correlation: { ...first.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { released.release(); try { await pending; } finally { env.files.beforeSync = null; await env.close(); } }
  }, 120000);

  it("合法Schema的预算、末份、来源、完成动作、任务推进、ActionResult和事件篡改拒绝私存及合法哈希重放", async () => {
    const env = await setup(true);
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), draft = completion(env), submit = vi.spyOn(env.port, "submit");
      const source = env.input.task.value.snapshot.sources[0]!;
      const edits = [
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "22"),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.changes[0].replacement.value.progress!, "portion_delivered_steps", "2"),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.payload.action_result.progress.dependency_versions, "sources", [{ source_id: source.source_id,
          batch_id: source.batch_id, source_version: 999, inventory_id: source.source_id, inventory_version: 1 }]),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.changes[1].replacement.value.liquid_path.last_completed_action!, "action", ActionType.Water),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.changes[0].replacement.value, "status", TaskStatus.Running),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.payload.action_result, "completed_at", new Date(env.options.now() + 1).toISOString()),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.payload, "completion_event_id", randomUUID()),
      ];
      for (const edit of edits) {
        const forged = structuredClone(draft); expect(edit(forged)).toBe(true); expect(validDraft(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
        expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged, bytes, before);
      }
      expect(edits).toHaveLength(7); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
      expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("完成事件绑定event_id并采用闭合草稿和日志Schema", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), draft = completion(env), source = replay(env), submit = vi.spyOn(env.port, "submit");
      const boundary = source.status().last_verified_boundary!, good = encoded(env, source, draft);
      expect(validRecord(good.record).valid).toBe(true); expect(() => encoded(env, source, draft, randomUUID())).toThrow();
      const { record_hash: _hash, ...unsigned } = { ...good.record, event_id: randomUUID() };
      const mismatched = { ...unsigned, record_hash: createHash("sha256").update(canonicalJson(unsigned)).digest("hex") };
      expect(validRecord(mismatched).valid).toBe(true);
      expect(() => source.consumeLine(Buffer.from(`${canonicalJson(mismatched)}\n`), env.segment)).toThrow();
      expect(source.status().last_verified_boundary).toEqual(boundary); assertViews(source, before);
      for (const mutate of [
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.payload, "transfer_node_id", randomUUID()),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.correlation, "unit_id", randomUUID()),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy, "changes", [copy.changes[0]]),
        (copy: DropwiseCompletionCommit) => Reflect.set(copy.payload, "action_result", null),
      ]) {
        const forged = structuredClone(draft); mutate(forged); expect(validDraft(forged).valid).toBe(false);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      }
      const extraRecord = structuredClone(good.record); Reflect.set(extraRecord.payload, "inventory_id", randomUUID());
      expect(validRecord(extraRecord).valid).toBe(false);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.close(); }
  }, 120000);

  it("同步故障冻结普通提交并保留已发布PostClean、物理事实、库存与预算", async () => {
    const env = await setup(true);
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), draft = completion(env), submit = vi.spyOn(env.port, "submit");
      replay(env);
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected dropwise completion sync failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect(env.writer.status().fault).not.toBeNull(); const uncertain = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(completion(env))).status).toBe(WriteStatus.StorageFault);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(uncertain); expect(submit).not.toHaveBeenCalled();
      replay(env, bytes, before);
      replay(env, uncertain, { ...before, task: draft.changes[0].replacement, device: draft.changes[1].replacement });
    } finally { await env.close(); }
  }, 120000);

  it.each([false, true])("正式commitRecovery保留计量；完成同内容返回新epoch原回执，未完成和换身份旧内容拒绝（已完成=%s）", async published => {
    const env = await setup(true);
    try {
      await env.pauseHeartbeat(); const draft = completion(env), submit = vi.spyOn(env.port, "submit"), first = published ? await env.writer.commit(draft) : null;
      if (first) expect(first.status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles(), segment = randomUUID();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: segment, enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, bytes = Buffer.from(files.bytes);
      expect(task.value.status).toBe(published ? TaskStatus.Succeeded : TaskStatus.Interrupted);
      expect(task.value.progress).toEqual(before.task.value.progress); expect(task.value.budgets).toEqual(before.task.value.budgets);
      expect(device.value.resources.SYRINGE.position).toMatchObject({ knowledge: PhysicalKnowledge.Unknown,
        candidate: { value: before.device.value.resources.SYRINGE.position.value } });
      expect(device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Unknown,
        candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
      if (first?.status === WriteStatus.Durable) expect(await writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted,
        receipt: { ...first.receipt, storage_epoch: writer.status().storage_epoch } });
      else expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected);
      expect((await writer.commit({ ...draft, commit_id: randomUUID(), correlation: { ...draft.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(() => DropwiseCompletionContext.create({ task, device, now_ms: env.options.now() })).toThrow();
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
      const recovered = replay(env);
      for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) recovered.consumeLine(Buffer.from(`${line}\n`), segment);
      assertViews(recovered, { ...before, task, device }); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  }, 120000);
});
