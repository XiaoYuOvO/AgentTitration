import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { WaterLifecycleOperation } from "../../../contracts/src/water-lifecycle-commit.js";
import type { WaterIntakeDraft } from "../../../contracts/src/water-lifecycle-commit.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { prepareWaterIntakeCommit } from "../../src/application/tasks/transfer/water-lifecycle-draft.js";
import { reserveUvTask } from "../../src/application/tasks/actions/uv-task-reserve.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionContext } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

async function setup() {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = fixtureId(3000), instance = fixtureId(3001);
  const writer = new JournalWriter({ files, handle: files.handle, codec, service_instance_id: instance, segment_id: segment,
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_simulation_commits: true });
  const base = createWaterPositionContext(), path = base.device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
  const { content_hash: _hash, ...content } = base.task.value.snapshot, snapshotContent = { ...content, bindings: { ...content.bindings, uv_pump: fixtureId(43) } };
  const snapshot = { ...snapshotContent, content_hash: createHash("sha256").update(canonicalJson(snapshotContent)).digest("hex") };
  const input = await seedWaterPosition(writer, { ...base, task: { ...base.task, value: { ...base.task.value, snapshot, progress: null,
    budgets: base.task.value.budgets.map(budget => ({ ...budget, used_steps: "0", reserved_steps: "0" })) } },
    device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources, SYRINGE: base.device.value.resources.X, UV: base.device.value.resources.X },
      capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X, UV: base.device.value.capabilities.X },
      liquid_path: { ...path, syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } } });
  const current = () => ({ ...input, task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!,
    inventories: input.inventories.map(entry => writer.readInventory(entry.entity_id)!), now_ms: 4000 });
  return { files, codec, writer, segment, instance, input, current };
}
type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): WaterIntakeDraft {
  return prepareWaterIntakeCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(3002),
    correlation: { unit_id: fixtureId(3003), communication_generation: fixtureId(3004), pico_request_id: 99 } });
}
function views(env: Environment) { const { task, device, inventories } = env.current(); return { task, device, inventories }; }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
function expectReplayReject(env: Environment, candidate: WaterIntakeDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const before = [source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(43))];
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Water lifecycle does not match");
  expect([source.readTask(env.input.task.entity_id), source.readDevice(env.input.device.entity_id), source.readInventory(fixtureId(43))]).toEqual(before);
  expect(source.status().last_verified_boundary).toEqual(boundary);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function reserveOtherUse(env: Environment) {
  const input = env.current(), action = { action: ActionType.Uv, volume_ml: 0.00875 } as const, calibration = input.task.value.snapshot.calibrations.UV;
  const task: ActionContext["task"] = { ...input.task, entity_id: fixtureId(3010), version: 1, value: { ...input.task.value, task_id: fixtureId(3010),
    status: TaskStatus.Accepted, task_version: 1, progress_seq: 0, action_ids: [fixtureId(3011)], plan: { move_list: [action], initial_volumes_ml: {} },
    started_at: null, progress: null, budgets: [{ action_id: fixtureId(3011), action_index: 0, budget_nl: "8750", used_steps: "0", reserved_steps: "0",
      calibration_id: calibration.calibration_id, calibration_version: calibration.version }] } };
  expect((await env.writer.commit({ event_type: JournalEventType.TaskAccepted, commit_id: randomUUID(), correlation: { task_id: task.entity_id, operation_id: randomUUID() },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: 0, replacement: task }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: task.value.plan } })).status).toBe(WriteStatus.Durable);
  const execution = { unit_id: randomUUID(), operation_id: randomUUID(), pause_id: randomUUID() };
  const reservation = reserveUvTask({ ...input, task, execution_identity: execution }, { action_id: fixtureId(3011), action_index: 0, node_id: fixtureId(3012) });
  const { action_result, phase, ...fields } = reservation;
  expect((await env.writer.commit({ ...fields, event_type: JournalEventType.EffectCommitted, commit_id: randomUUID(),
    correlation: { task_id: task.entity_id, action_id: fixtureId(3011), unit_id: execution.unit_id, operation_id: execution.operation_id },
    payload: { operation: TaskCommitOperation.Advance, phase, action_result } })).status).toBe(WriteStatus.Durable);
}
describe("固定水源取液准备提交", () => {
  it("空进度一次发布 source/lift，预算设备库存保持原值且重放同值", async () => {
    const env = await setup(), before = views(env), candidate = draft(env);
    expect(candidate.payload.operation).toBe(WaterLifecycleOperation.PrepareIntake);
    expect(candidate.correlation).not.toHaveProperty("unit_id"); expect(candidate.correlation).not.toHaveProperty("communication_generation");
    expect(candidate.correlation).not.toHaveProperty("pico_request_id");
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
    const after = views(env); expect(after.task.value.progress).toMatchObject({ stage: "source", batch_steps: "100", delivered_steps: "0", transfer_progress: { stage: "lift", direction: "aspirate" },
      dependency_versions: { sources: [{ source_id: fixtureId(43), inventory_id: fixtureId(43), inventory_version: 1 }] } });
    expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
    const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
    for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
  });
  it("同步前旧进度可见，同步后只发布任务", async () => {
    const env = await setup(), before = views(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const candidate = draft(env), pending = env.writer.commit(candidate);
    try { await entered.promise; expect(views(env)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(env.current().task).toEqual(candidate.changes[0].replacement); expect(env.current().inventories).toEqual(before.inventories); expect(env.current().device).toEqual(before.device);
    } finally { released.release(); }
  });
  it("同步失败保留原实体，后续提交继续阻塞", async () => {
    const env = await setup(), candidate = draft(env), before = views(env);
    env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
  });
  it("篡改选量、预算、库存依赖及版本在写入器与合法哈希重放中均拒绝", async () => {
    const env = await setup(), candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    const edits = [(copy: WaterIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.progress!, "batch_steps", "99"),
      (copy: WaterIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "100"),
      (copy: WaterIntakeDraft) => Reflect.set(copy.changes[0].replacement.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2),
      (copy: WaterIntakeDraft) => Reflect.set(copy.payload, "expected_inventory_version", 2),
      (copy: WaterIntakeDraft) => Reflect.set(copy.payload, "inventory_id", fixtureId(44)),
      (copy: WaterIntakeDraft) => Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1)];
    for (const edit of edits) { const copy = structuredClone(candidate); edit(copy); expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expectReplayReject(env, copy); }
  });
  it("原生关联、额外字段及库存实体替换违反闭合 Schema", async () => {
    const env = await setup(), candidate = draft(env), bytes = Buffer.from(env.files.bytes);
    for (const invalid of [{ ...candidate, correlation: { ...candidate.correlation, unit_id: randomUUID() } }, { ...candidate, extra: true },
      { ...candidate, changes: [...candidate.changes, { entity_kind: EntityKind.Inventory, entity_id: fixtureId(43), expected_version: 1, replacement: env.current().inventories[2] }] }]) {
      expect((await env.writer.commit(invalid as WaterIntakeDraft)).status).toBe(WriteStatus.Rejected);
    }
    expect(env.files.bytes).toEqual(bytes);
  });
  it("其他已提交用量改变库存后，任务版本未变也拒绝旧库存候选", async () => {
    const env = await setup(), old = env.current(), stale = draft(env, old); await reserveOtherUse(env);
    expect(env.current().task).toEqual(old.task); expect(env.current().inventories.find(entry => entry.entity_id === fixtureId(43))?.version).toBe(2);
    const current = env.current(), inventoryStale = draft(env, { ...current, inventories: old.inventories }), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect(inventoryStale.payload.expected_device_version).toBe(current.device.version);
    expect(inventoryStale.payload.expected_inventory_version).toBe(1);
    for (const candidate of [stale, inventoryStale]) { expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, candidate); }
    expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    const fresh = draft(env); expect(fresh.payload.expected_inventory_version).toBe(2); expect((await env.writer.commit(fresh)).status).toBe(WriteStatus.Durable);
  });
  it("两个旧准备排队时仅首个生效", async () => {
    const env = await setup(), first = draft(env), second = draft(env), entered = gate(), released = gate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(first); await entered.promise; const queued = env.writer.commit(second); released.release();
    expect((await pending).status).toBe(WriteStatus.Durable); const before = views(env), bytes = Buffer.from(env.files.bytes);
    expect((await queued).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("正式恢复保留库存与零预算，拒绝旧取液准备", async () => {
    const env = await setup(), stale = draft(env); expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
    const recovery = replay(env).sealForRecovery(), files = new MemoryJournalFiles();
    const writer = new JournalWriter({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: recovery.status().last_verified_boundary,
      storage_epoch: 2, enable_simulation_commits: true, recovery_source: recovery, service_instance_id: fixtureId(3020), segment_id: fixtureId(3021) });
    expect((await writer.commitRecovery({ recovery_event_id: fixtureId(3022), commit_id: fixtureId(3023), operation_id: fixtureId(3024), now_ms: 10000 })).status).toBe(WriteStatus.Durable);
    expect(writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ used_steps: "0", reserved_steps: "0" }] });
    expect(writer.readInventory(fixtureId(43))).toMatchObject({ value: { remaining: env.current().inventories[2]!.value.remaining, reserved: { numerator: "0", denominator: "1" } } });
    const before = writer.readTask(env.input.task.entity_id), bytes = Buffer.from(files.bytes);
    expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected); expect(writer.readTask(env.input.task.entity_id)).toEqual(before); expect(files.bytes).toEqual(bytes);
  });
});
