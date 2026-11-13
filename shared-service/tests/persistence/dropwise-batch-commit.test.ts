import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { DropwiseBatchFinishCommitSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import type { DropwiseBatchFinishCommit } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { SimulationBusinessEntity } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DropwiseIntakeErrorCode as Code } from "../../src/application/tasks/dropwise-intake-context.js";
import { prepareDropwiseBatchFinishCommit } from "../../src/application/tasks/dropwise-lifecycle-draft.js";
import { dropwiseLifecycleMatches } from "../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseBatchFinishInput, dropwiseBatchFinishRuntime as setup } from "../fixtures/dropwise-batch-finish.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
type Input = ReturnType<typeof createDropwiseBatchFinishInput>;
const validDraft = createValidator(DropwiseBatchFinishCommitSchema, true);
function parent(input: Pick<Input, "task">) {
  const value = input.task.value.progress;
  if (value?.action !== ActionType.Dropwise || value.completed) throw new Error("Dropwise required.");
  return value;
}
function candidate(input: Pick<Input, "task" | "device" | "now_ms">, clean_node_id: string | null = null): DropwiseBatchFinishCommit {
  const progress = parent(input);
  if (!progress.transfer_progress) throw new Error("Completed transfer required.");
  return prepareDropwiseBatchFinishCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: progress.node_id,
    transfer_node_id: progress.transfer_progress.node_id, clean_node_id,
    correlation: { unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function progress(draft: DropwiseBatchFinishCommit) { return parent({ task: draft.changes[0].replacement }); }
function views(env: Runtime) {
  const { task, device } = env.current();
  return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) };
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Runtime, draft: DropwiseBatchFinishCommit) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Dropwise lifecycle does not match");
  expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function entities(input: Input) {
  const result = new Map<string, SimulationBusinessEntity>();
  for (const entry of [input.task, input.device, ...input.inventories]) result.set(`${entry.entity_kind}/${entry.entity_id}`, entry);
  return result;
}
function fourth(fraction_only = false) {
  return createDropwiseBatchFinishInput(true, pump => {
    Object.assign(parent(pump), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Reflect.set(parent(pump).transfer_progress!, "selected_steps", "1");
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "7", reserved_steps: "1" });
    if (fraction_only) Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "51", denominator: "2" });
  });
}
function final(empty = false, post_clean_count = 0) {
  return createDropwiseBatchFinishInput(true, pump => {
    Object.assign(parent(pump), { portion_index: 9, portion_steps: "3", portion_delivered_steps: "0", delivered_steps: "20", batch_index: 2, deadline_at: new Date(pump.now_ms).toISOString() });
    Reflect.set(parent(pump).transfer_progress!, "selected_steps", "3");
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
    const action = pump.task.value.plan.move_list[0];
    if (action?.action !== ActionType.Dropwise) throw new Error("Dropwise action required.");
    Reflect.set(action, "post_clean_count", post_clean_count);
    if (empty) Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "75", denominator: "1" });
  });
}

describe("滴加批次收尾提交与重放", () => {
  it.each([false, true])("两条真实入口首份满份只交接Interval，预算期限保持、零发送、完整重放及回执幂等（已补取=%s）", async completed => {
    const env = await setup(completed), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), draft = candidate(env.current()), sends = records(env).filter(record => record.event_type === JournalEventType.SendIntent).length;
      expect(before.task.value).toMatchObject({ budgets: [{ used_steps: "2", reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense,
        portion_index: 0, portion_steps: "2", portion_delivered_steps: "2", delivered_steps: "2", transfer_progress: { stage: TransferStage.Done } } });
      expect(parent(before).deadline_at).not.toBeNull();
      expect(draft.payload).toMatchObject({ operation: DropwiseLifecycleOperation.FinishBatch, action_result: null,
        parent_node_id: parent(before).node_id, transfer_node_id: parent(before).transfer_progress!.node_id, clean_node_id: null });
      expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]); expect(draft.changes).toHaveLength(1);
      expect(draft.payload).not.toHaveProperty("inventory_id");
      for (const field of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(draft.correlation).not.toHaveProperty(field);
      const first = await env.writer.commit(draft); expect(first.status).toBe(WriteStatus.Durable);
      const after = views(env); expect(after.task).toEqual(draft.changes[0].replacement);
      expect(after.task.value.progress).toMatchObject({ stage: DropwiseStage.Interval, portion_index: 1, portion_steps: "2", portion_delivered_steps: "0",
        delivered_steps: "2", batch_index: 0, deadline_at: parent(before).deadline_at, transfer_progress: null, clean_progress: null });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress?.dependency_versions).toEqual(parent(before).dependency_versions);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(submit).not.toHaveBeenCalled(); expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(sends); replay(env);
      if (first.status !== WriteStatus.Durable) throw new Error("Durable required.");
      const bytes = Buffer.from(env.files.bytes);
      expect(await env.writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt }); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保留Dispense/done与已用预算，排队旧收尾在首次发布后拒绝", async () => {
    const env = await setup(), entered = gate(), released = gate(), before = views(env), first = candidate(env.current()), second = candidate(env.current());
    const submit = vi.spyOn(env.port, "submit");
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Batch finish did not reach sync."); })]);
      const queued = env.writer.commit(second); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release();
      expect((await pending).status).toBe(WriteStatus.Durable); const after = views(env), bytes = Buffer.from(env.files.bytes);
      expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it("同步失败保持原Done、预算、设备与库存并冻结后续普通提交", async () => {
    const env = await setup();
    try {
      const before = views(env), draft = candidate(env.current()), submit = vi.spyOn(env.port, "submit");
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected dropwise batch finish fault.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect((await env.writer.commit(candidate(env.current()))).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it("合法Schema的份下标、两层量、期限、预算、来源依赖、父子身份及设备版本篡改在私存与合法哈希重放拒绝", async () => {
    const env = await setup(true);
    try {
      const draft = candidate(env.current()), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits = [(copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy), "portion_index", 2),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy), "portion_steps", "3"),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy), "portion_delivered_steps", "1"),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy), "delivered_steps", "3"),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy), "deadline_at", new Date(Date.parse(progress(copy).deadline_at!) + 1000).toISOString()),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "used_steps", "1"),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(progress(copy).dependency_versions.sources[0]!, "inventory_version", 999),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.payload, "parent_node_id", randomUUID()),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.payload, "transfer_node_id", randomUUID()),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1)];
      for (const edit of edits) {
        const forged = structuredClone(draft); edit(forged); expect(validDraft(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
      }
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("同版本读取副本修改deadline不能改变私存期限", async () => {
    const env = await setup();
    try {
      const before = views(env), input = env.current(), deadline = new Date(Date.parse(parent(input).deadline_at!) + 1000).toISOString();
      Reflect.set(parent(input), "deadline_at", deadline); const forged = candidate(input);
      expect(input.task.version).toBe(before.task.version); expect(progress(forged).deadline_at).toBe(deadline); expect(validDraft(forged).valid).toBe(true);
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); rejectReplay(env, forged);
      expect((await env.writer.commit(candidate(env.current()))).status).toBe(WriteStatus.Durable); expect(parent(views(env)).deadline_at).toBe(parent(before).deadline_at); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("闭合变体、错误父子身份与本地任务模式拒绝", async () => {
    const env = await setup();
    try {
      const input = env.current(), draft = candidate(input), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const edit of [(copy: DropwiseBatchFinishCommit) => Reflect.set(copy.correlation, "unit_id", randomUUID()),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.payload, "inventory_id", fixtureId(41)),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy.payload, "operation", "unsupported"),
        (copy: DropwiseBatchFinishCommit) => Reflect.set(copy, "changes", [...copy.changes, { entity_kind: EntityKind.Device, entity_id: before.device.entity_id,
          expected_version: before.device.version, replacement: before.device }])]) {
        const forged = structuredClone(draft); edit(forged); expect(validDraft(forged).valid).toBe(false); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      }
      const identity = { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent(input).node_id,
        transfer_node_id: parent(input).transfer_progress!.node_id, clean_node_id: null, correlation: {} };
      for (const invalid of [{ ...identity, parent_node_id: randomUUID() }, { ...identity, transfer_node_id: randomUUID() }])
        expect(() => prepareDropwiseBatchFinishCommit(input, invalid)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
      const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
        storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
      expect((await writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes.byteLength).toBe(0); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("正式恢复保留交接进度预算，已发布重试只返原回执，未发布及换身份内容拒绝（已交接=%s）", async finished => {
    const env = await setup();
    try {
      const stale = candidate(env.current()), published = finished ? await env.writer.commit(stale) : null;
      if (published) expect(published.status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, bytes = Buffer.from(files.bytes);
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: before.task.value.progress, budgets: before.task.value.budgets });
      if (published?.status === WriteStatus.Durable) expect(await writer.commit(stale)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: { ...published.receipt, storage_epoch: writer.status().storage_epoch } });
      else expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected);
      expect((await writer.commit({ ...stale, commit_id: randomUUID(), correlation: { ...stale.correlation, operation_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      expect(() => prepareDropwiseBatchFinishCommit({ task, device, now_ms: env.options.now() }, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: task.value.progress!.node_id, transfer_node_id: stale.payload.transfer_node_id, clean_node_id: null, correlation: {} }))
        .toThrowError(expect.objectContaining({ code: finished ? Code.InvalidIdentity : Code.InvalidState }));
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    } finally { await env.port.close(); }
  }, 60000);
  it("纯fixture真实泵与抬针的部分份Target/Source及最终PostClean走同一私存重算，不发布多份运行时", () => {
    const reusable = fourth(), exhausted = fourth(true), remaining = final(), clean = final(true, 1);
    const cases = [
      { input: reusable, stage: DropwiseStage.Target, batch_index: 2, delivered_steps: "8", clean_node_id: null },
      { input: exhausted, stage: DropwiseStage.Source, batch_index: 3, delivered_steps: "8", clean_node_id: null },
      { input: remaining, stage: DropwiseStage.PostClean, batch_index: 2, delivered_steps: "23", clean_node_id: null },
      { input: clean, stage: DropwiseStage.PostClean, batch_index: 2, delivered_steps: "23", clean_node_id: fixtureId(7502) },
    ];
    for (const entry of cases) {
      const before = structuredClone(entry.input), draft = candidate(entry.input, entry.clean_node_id);
      expect(parent(entry.input).transfer_progress).toMatchObject({ stage: TransferStage.Done, confirmed_steps: entry.delivered_steps === "8" ? "1" : "3" });
      expect(validDraft(draft).valid).toBe(true); expect(dropwiseLifecycleMatches(entities(entry.input), draft)).toBe(true);
      expect(progress(draft)).toMatchObject({ stage: entry.stage, batch_index: entry.batch_index, delivered_steps: entry.delivered_steps, deadline_at: null, transfer_progress: null,
        portion_index: entry.delivered_steps === "8" ? 3 : 9, portion_steps: "3", portion_delivered_steps: entry.delivered_steps === "8" ? "2" : "3" });
      expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.budgets).toEqual(entry.input.task.value.budgets);
      expect(draft.changes[0].replacement.value.budgets[0]).toMatchObject({ used_steps: entry.delivered_steps, reserved_steps: "0" });
      const forged = structuredClone(draft); Reflect.set(progress(forged), "batch_index", entry.batch_index + 1);
      expect(validDraft(forged).valid).toBe(true); expect(dropwiseLifecycleMatches(entities(entry.input), forged)).toBe(false); expect(entry.input).toEqual(before);
    }
    expect(exhausted.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1", denominator: "2" });
    expect(remaining.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1001", denominator: "2" });
    expect(progress(candidate(remaining)).clean_progress).toBeNull();
    expect(clean.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    const cleanDraft = candidate(clean, fixtureId(7502));
    expect(progress(cleanDraft).clean_progress).toMatchObject({ strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: 1, node_id: fixtureId(7502) });
    const alteredClean = structuredClone(cleanDraft); Reflect.set(progress(alteredClean).clean_progress!, "cycle_count", 2);
    expect(validDraft(alteredClean).valid).toBe(true); expect(dropwiseLifecycleMatches(entities(clean), alteredClean)).toBe(false);
    const wrongNode = structuredClone(cleanDraft); Reflect.set(wrongNode.payload, "clean_node_id", fixtureId(7503));
    expect(validDraft(wrongNode).valid).toBe(true); expect(dropwiseLifecycleMatches(entities(clean), wrongNode)).toBe(false);
    const copy = structuredClone(exhausted); Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
    const target = candidate(copy); expect(progress(target).stage).toBe(DropwiseStage.Target); expect(dropwiseLifecycleMatches(entities(exhausted), target)).toBe(false);
    const nonempty = final(false, 1), emptyCopy = structuredClone(nonempty);
    Reflect.set(emptyCopy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" });
    expect(dropwiseLifecycleMatches(entities(nonempty), candidate(emptyCopy, fixtureId(7502)))).toBe(false);
    const full = createDropwiseBatchFinishInput();
    expect(parent(full).deadline_at).toBe(new Date(25000 + full.task.value.snapshot.actions.dropwise_interval_ms).toISOString());
    expect(progress(candidate(full)).deadline_at).toBe(parent(full).deadline_at);
  });
});
