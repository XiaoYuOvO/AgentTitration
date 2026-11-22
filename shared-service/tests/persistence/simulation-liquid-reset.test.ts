import { rehashVisionWindowRecord } from "../fixtures/vision-window.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { MotionMode } from "../../../contracts/src/device-results.js";
import { SimulationLiquidResetDraftSchema } from "../../../contracts/src/simulation-liquid-reset.js";
import type { SimulationLiquidResetDraft } from "../../../contracts/src/simulation-liquid-reset.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareSimulationLiquidReset } from "../../src/application/device/prepare-simulation-liquid-reset.js";
import type { SimulationLiquidResetInput } from "../../src/application/device/prepare-simulation-liquid-reset.js";
import { BusinessCommitPreparationStatus, snapshotBusinessCommit } from "../../src/infrastructure/persistence/business-commit-state.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createWaterPositionContext, waterPositionBinding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

async function setup(task = false, reserved = false) {
  const raw = createWaterPositionContext(), path = raw.device.value.liquid_path, axis = raw.device.value.resources.X;
  if (path.knowledge !== StateCertainty.Known || axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known fixture values required.");
  const source = { ...raw, inventories: raw.inventories.map((entry, index) => reserved && index === 0 ? { ...entry, value: { ...entry.value, reserved: { numerator: "1", denominator: "1" } } } : entry),
    device: { ...raw.device, value: { ...raw.device.value, capabilities: { ...raw.device.value.capabilities, SYRINGE: raw.device.value.capabilities.X },
      resources: { ...raw.device.value.resources, SYRINGE: { ...axis, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } } },
      liquid_path: { ...path, knowledge: StateCertainty.Unknown, syringe_contents: { knowledge: StateCertainty.Unknown, value: null, basis: null,
        evidence_ids: [], candidate: { value: path.syringe_contents.value, basis: path.syringe_contents.basis, evidence_ids: path.syringe_contents.evidence_ids,
          device_state_version: path.syringe_contents.device_state_version }, device_state_version: raw.device.value.device_state_version, unknown_reason: PhysicalUnknownReason.RecoveryRequired } } } } } as const;
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = randomUUID(), instance = waterPositionBinding.service_instance_id;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: instance, segment_id: segment, enable_simulation_commits: true });
  await seedWaterPosition(writer, source, !task);
  return { files, codec, segment, instance, writer, source };
}
type Environment = Awaited<ReturnType<typeof setup>>;
function input(env: Environment): SimulationLiquidResetInput {
  return { device: env.writer.readDevice(env.source.device.entity_id)!, inventories: env.source.inventories.map(entry => env.writer.readInventory(entry.entity_id)!),
    unfinished_task_ids: env.writer.unfinishedTaskIds(), commit_id: randomUUID(), reset_event_id: randomUUID(), operation_id: randomUUID(),
    service_instance_id: env.instance, communication_generation: waterPositionBinding.communication_generation };
}
function views(env: Environment) { const current = input(env); return { device: current.device, inventories: current.inventories, tasks: env.writer.unfinishedTaskIds().map(id => env.writer.readTask(id)) }; }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2); for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment); return source;
}
function encoded(env: Environment, draft: SimulationLiquidResetDraft, event_id = draft.payload.reset_event_id) {
  const boundary = replay(env).status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  return env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id, service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
}
function expectReplayReject(env: Environment, draft: SimulationLiquidResetDraft) {
  const source = replay(env), before = source.readDevice(draft.payload.device_id), boundary = source.status().last_verified_boundary;
  expect(() => source.consumeLine(encoded(env, draft).bytes, env.segment)).toThrow();
  expect(source.readDevice(draft.payload.device_id)).toEqual(before); expect(source.status().last_verified_boundary).toEqual(boundary);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("模拟会话液路重置声明", () => {
  it("实际事件绑定空针筒证据，库存资源保持原值，同内容重试复用回执", async () => {
    const env = await setup(), before = views(env), draft = prepareSimulationLiquidReset(input(env)), result = await env.writer.commit(draft);
    expect(result.status).toBe(WriteStatus.Durable); if (result.status !== WriteStatus.Durable) throw new Error("Durable declaration required.");
    expect(result.receipt.event_id).toBe(draft.payload.reset_event_id); const after = views(env), path = after.device.value.liquid_path;
    expect(after.device.version).toBe(before.device.version + 1); expect(after.device.value.device_state_version).toBe(before.device.value.device_state_version + 1);
    expect(path).toMatchObject({ version: before.device.value.liquid_path.version + 1, knowledge: StateCertainty.Known, last_source: null, last_completed_action: null, skip_basis: null,
      syringe_contents: { knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null }, basis: PhysicalBasis.SimulationDeclared,
        evidence_ids: [result.receipt.event_id], candidate: null, unknown_reason: null } });
    expect(path.valve).toEqual(before.device.value.liquid_path.valve); expect(after.device.value.resources).toEqual(before.device.value.resources);
    expect(after.device.value.capabilities).toEqual(before.device.value.capabilities); expect(after.inventories).toEqual(before.inventories);
    const saved = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!); expect(saved.event_type).toBe(JournalEventType.SimulationLiquidReset); expect(saved.event_id).toBe(saved.payload.reset_event_id);
    const source = replay(env); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
    for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    const bytes = Buffer.from(env.files.bytes); expect(await env.writer.commit(draft)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: result.receipt }); expect(env.files.bytes).toEqual(bytes);
    const repeated = prepareSimulationLiquidReset(input(env)); expect((await env.writer.commit(repeated)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, repeated);
  });
  it("同步前旧候选仍可见，刷盘后一起发布设备和代次前置检查", async () => {
    const env = await setup(), before = views(env), entered = gate(), released = gate(), draft = prepareSimulationLiquidReset(input(env));
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    try { const pending = env.writer.commit(draft); await entered.promise; expect(views(env)).toEqual(before);
      released.release(); expect((await pending).status).toBe(WriteStatus.Durable); expect(views(env).device).toEqual(draft.changes[0].replacement);
    } finally { released.release(); }
  });
  it("同步失败保留旧设备、未知候选及库存", async () => {
    const env = await setup(), before = views(env); env.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await env.writer.commit(prepareSimulationLiquidReset(input(env)))).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before); expect(env.writer.status().fault).not.toBeNull();
  });
  it("两个排队声明仅发布首个，新的提交UUID不能再次重置", async () => {
    const env = await setup(), first = prepareSimulationLiquidReset(input(env)), second = prepareSimulationLiquidReset(input(env));
    const result = await Promise.all([env.writer.commit(first), env.writer.commit(second)]); expect(result.map(entry => entry.status)).toEqual([WriteStatus.Durable, WriteStatus.Rejected]);
    expect(views(env).device).toEqual(first.changes[0].replacement);
  });
  it("排队期间任务先受理，旧重置候选在出队时拒绝", async () => {
    const env = await setup(), draft = prepareSimulationLiquidReset(input(env)), before = views(env), original = env.source.task;
    const accepted = { ...original, value: { ...original.value, status: TaskStatus.Accepted, started_at: null, progress: null,
      budgets: original.value.budgets.map(budget => ({ ...budget, used_steps: "0", reserved_steps: "0" })) } };
    const accepting = env.writer.commit({ event_type: JournalEventType.TaskAccepted, commit_id: randomUUID(), correlation: { operation_id: randomUUID(), task_id: accepted.entity_id },
      input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: accepted.entity_id, expected_version: 0, replacement: accepted }],
      payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: accepted.value.plan } });
    const resetting = env.writer.commit(draft);
    expect((await accepting).status).toBe(WriteStatus.Durable); expect((await resetting).status).toBe(WriteStatus.Rejected);
    expect(views(env).device).toEqual(before.device); expect(views(env).inventories).toEqual(before.inventories); expect(env.writer.readTask(accepted.entity_id)).toEqual(accepted);
    const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
    expect(records.some(record => record.event_type === JournalEventType.SimulationLiquidReset)).toBe(false);
    const source = replay(env); expect(source.readTask(accepted.entity_id)).toEqual(accepted); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  });
  it.each([false, true])("持久化状态复核拒绝省略的占用前提（库存占用=%s）", async stock => {
    const env = await setup(!stock, stock), current = input(env), before = views(env), bytes = Buffer.from(env.files.bytes);
    expect(() => prepareSimulationLiquidReset(current)).toThrow();
    const forged = prepareSimulationLiquidReset({ ...current, unfinished_task_ids: [], inventories: [] });
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expectReplayReject(env, forged);
  });
  it("重算哈希后仍拒绝与模拟液路重置声明不一致的日志事件身份", async () => {
    const env = await setup(), candidate = prepareSimulationLiquidReset(input(env)), source = replay(env);
    const record = JSON.parse(Buffer.from(encoded(env, candidate).bytes).toString("utf8"));
    record.event_id = randomUUID();
    const prior = source.status().last_verified_boundary;
    expect(() => source.consumeLine(rehashVisionWindowRecord(record), env.segment)).toThrow();
    expect(source.status().last_verified_boundary).toEqual(prior);
  });

  it("版本、内容、依据及关联篡改在写入器和合法哈希重放均拒绝", async () => {
    const env = await setup(), draft = prepareSimulationLiquidReset(input(env)), before = views(env), bytes = Buffer.from(env.files.bytes);
    const mutations = [(copy: SimulationLiquidResetDraft) => Reflect.set(copy.changes[0].replacement.value.liquid_path.syringe_contents.value!.volume_nl, "numerator", "1"),
      (copy: SimulationLiquidResetDraft) => Reflect.set(copy.changes[0].replacement.value.liquid_path.syringe_contents, "basis", PhysicalBasis.Measured),
      (copy: SimulationLiquidResetDraft) => Reflect.set(copy.changes[0].replacement.value.resources.SYRINGE.position, "value", 7),
      (copy: SimulationLiquidResetDraft) => Reflect.set(copy, "changes", [{ ...copy.changes[0], expected_version: 99 }]),
      (copy: SimulationLiquidResetDraft) => Reflect.set(copy.payload, "reset_event_id", randomUUID())];
    for (const mutate of mutations) { const copy = structuredClone(draft); mutate(copy); expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expectReplayReject(env, copy); }
    for (const copy of [{ ...draft, payload: { ...draft.payload, service_instance_id: randomUUID() } }, { ...draft, correlation: { ...draft.correlation, communication_generation: randomUUID() } }]) {
      expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expect(() => encoded(env, copy)).toThrow();
    }
    expect(() => encoded(env, draft, randomUUID())).toThrow(); expect(createValidator(SimulationLiquidResetDraftSchema)({ ...draft, correlation: { ...draft.correlation, pico_request_id: 7 } }).valid).toBe(false);
    expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
  });
  it("同代次前置检查经重放与fork保留，副本发布不改变原索引", async () => {
    const env = await setup(), source = replay(env), boundary = source.status().last_verified_boundary!;
    const state = SimulationJournalReplay.takeRecoveryState(source.finalizeForRecovery(), 2, boundary, randomUUID()).business, copy = state.fork(), draft = prepareSimulationLiquidReset(input(env));
    const prepared = copy.prepare(snapshotBusinessCommit(draft, true)); expect(prepared.status).toBe(BusinessCommitPreparationStatus.Ready);
    if (prepared.status !== BusinessCommitPreparationStatus.Ready) throw new Error("Prepared copy required.");
    prepared.publish({ ...boundary, record_seq: boundary.record_seq + 1, event_id: draft.payload.reset_event_id });
    expect(state.prepare(snapshotBusinessCommit(draft, true)).status).toBe(BusinessCommitPreparationStatus.Ready);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const rebuilt = replay(env), claimed = SimulationJournalReplay.takeRecoveryState(rebuilt.finalizeForRecovery(), 2, rebuilt.status().last_verified_boundary, randomUUID()).business;
    expect(claimed.fork().prepare(snapshotBusinessCommit(prepareSimulationLiquidReset(input(env)), true)).status).toBe(WriteStatus.Rejected);
  });
  it("正式恢复将声明退为候选，库存保持原值且旧声明无法继续写入", async () => {
    const env = await setup(), draft = prepareSimulationLiquidReset(input(env)); expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const source = replay(env), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, storage_epoch: 2,
      initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, recovery_source: source.finalizeForRecovery(), service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() })).status).toBe(WriteStatus.Durable);
    expect(writer.readDevice(env.source.device.entity_id)?.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { basis: PhysicalBasis.SimulationDeclared, value: { volume_nl: { numerator: "0", denominator: "1" } } } });
    for (const inventory of env.source.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
    expect((await writer.commit({ ...draft, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
  });
  it("纯候选拒绝错误代次、非零位置或未就绪运动状态", async () => {
    const env = await setup(), current = input(env);
    expect(() => prepareSimulationLiquidReset({ ...current, communication_generation: randomUUID() })).toThrow();
    expect(() => prepareSimulationLiquidReset({ ...current, device: { ...current.device, value: { ...current.device.value, mode: MotionMode.Hold } } })).toThrow();
    const position = current.device.value.resources.SYRINGE.position;
    if (position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    expect(() => prepareSimulationLiquidReset({ ...current, device: { ...current.device, value: { ...current.device.value, resources: { ...current.device.value.resources,
      SYRINGE: { ...current.device.value.resources.SYRINGE, position: { ...position, value: 1 } } } } } })).toThrow();
  });
});
