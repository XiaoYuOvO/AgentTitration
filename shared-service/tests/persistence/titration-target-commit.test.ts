import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { SimulationBusinessEntity } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationTargetDraftSchema, TitrationTargetRecordSchema, TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationTargetDraft } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakeErrorCode as Code } from "../../src/application/tasks/titration/titration-intake-context.js";
import { prepareTitrationTargetCommit } from "../../src/application/tasks/titration/titration-target-commit.js";
import { analyzeTaskAcceptanceResources } from "../../src/domain/task-acceptance-resources.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { publishedPositionAnchor } from "../../src/infrastructure/persistence/business-position-anchor.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createTitrationTargetStore as setup } from "../fixtures/titration-target.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function draft(env: Environment, input = env.current()): TitrationTargetDraft {
  const parent = input.task.value.progress;
  if (parent?.action !== ActionType.Titrate || parent.completed) throw new Error("Current titration required.");
  return prepareTitrationTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(),
    correlation: { request_id: randomUUID(), unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}
function parent(task: SimulationTaskEntity) {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed) throw new Error("Titration progress required.");
  return progress;
}
function progress(candidate: TitrationTargetDraft) { return parent(candidate.changes[0].replacement); }
function views(env: Environment) { const { task, device, inventories } = env.current(); return { task, device, inventories }; }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function rejectReplay(env: Environment, candidate: TitrationTargetDraft) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, before = views(env), { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: env.instance, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(createValidator(TitrationTargetRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
  for (const inventory of before.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}

describe("滴定首次目标准备提交", () => {
  it.each([false, true])("两条真实入口仅发布Target/Lift机械占位，零选量零预算且整链重放（完整取液=%s）", async completed => {
    const env = await setup(completed);
    try {
      const before = views(env), initial = parent(before.task), candidate = draft(env), count = records(env).length;
      expect(createValidator(TitrationTargetDraftSchema)(candidate).valid).toBe(true);
      expect(candidate.payload).toEqual({ operation: TitrationLifecycleOperation.PrepareTarget, action_result: null, device_id: before.device.entity_id,
        expected_device_version: before.device.version, parent_node_id: initial.node_id, transfer_node_id: progress(candidate).transfer_progress!.node_id, now_ms: candidate.payload.now_ms });
      for (const name of ["inventory_id", "expected_inventory_version"]) expect(candidate.payload).not.toHaveProperty(name);
      for (const name of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(candidate.correlation).not.toHaveProperty(name);
      expect(candidate.correlation).toMatchObject({ task_id: before.task.entity_id, action_id: initial.action_id });
      expect(candidate.input_event_ids).toEqual([]); expect(candidate.settlement_keys).toEqual([]);
      expect(candidate.changes).toHaveLength(1); expect(candidate.changes[0].entity_kind).toBe(EntityKind.Task);
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      const after = views(env), added = records(env).slice(count);
      expect(after.task).toEqual(candidate.changes[0].replacement);
      expect(after.task.value.progress).toMatchObject({ stage: TitrationStage.Target, node_index: initial.node_index + 1, vision_session_id: initial.vision_session_id,
        budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null, refill_request: null, refill_stage: null, final_review: null, endpoint: null,
        transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
          selected_steps: "0", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), pending_unit_id: null } });
      expect(parent(after.task).dependency_versions).toEqual(initial.dependency_versions);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
      expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(added).toHaveLength(1); expect(added[0].event_type).toBe(JournalEventType.TitrationLifecycleCommitted);
      expect(createValidator(TitrationTargetRecordSchema)(added[0]).valid).toBe(true);
      expect(added.some(record => record.event_type === JournalEventType.SendIntent || record.event_type === JournalEventType.DeviceObservation)).toBe(false);
      expect(records(env).filter(record => record.event_type === JournalEventType.TitrationLifecycleCommitted).map(record => record.payload.operation))
        .toEqual(completed ? [TitrationLifecycleOperation.Inspect, TitrationLifecycleOperation.PrepareIntake, TitrationLifecycleOperation.PrepareTarget]
          : [TitrationLifecycleOperation.Inspect, TitrationLifecycleOperation.PrepareTarget]);
      replay(env);
    } finally { await env.close(); }
  }, 60000);

  it("AlreadyCommitted返回原回执且已发布准备成为目标定位初始锚点", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), first = await env.writer.commit(candidate);
      expect(first.status).toBe(WriteStatus.Durable); if (first.status !== WriteStatus.Durable) throw new Error("Durable target required.");
      const before = views(env), bytes = Buffer.from(env.files.bytes);
      expect(await env.writer.commit(candidate)).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id: candidate.commit_id, receipt: first.receipt });
      expect((await env.writer.commit({ ...candidate, correlation: { ...candidate.correlation, request_id: randomUUID() } })).status).toBe(WriteStatus.Rejected);
      const entities = new Map<string, SimulationBusinessEntity>([[`task/${before.task.entity_id}`, before.task], [`device/${before.device.entity_id}`, before.device]]);
      expect(publishedPositionAnchor(candidate, entities, first.receipt)).toEqual({ operation_id: candidate.correlation.operation_id, commit_id: candidate.commit_id,
        task: before.task, device: before.device, receipt: first.receipt });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { await env.close(); }
  });

  it("同步前仍为旧任务和零预算，零发送且排队旧候选拒绝", async () => {
    const env = await setup(), before = views(env), first = draft(env), second = draft(env), entered = gate(), released = gate();
    const sendCount = records(env).filter(record => record.event_type === JournalEventType.SendIntent).length;
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.writer.commit(first);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Target did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(parent(views(env).task).reserved_steps).toBe("0");
      expect(records(env).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(sendCount);
      const queued = env.writer.commit(second); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      const after = views(env), bytes = Buffer.from(env.files.bytes); expect((await queued).status).toBe(WriteStatus.Rejected);
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); replay(env);
    } finally { released.release(); await pending; await env.close(); }
  });

  it("sync失败保持旧任务及物理状态并冻结后续提交", async () => {
    const env = await setup();
    try {
      const before = views(env), candidate = draft(env);
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected titration target preparation fault.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
      expect(env.writer.status().fault).not.toBeNull(); const bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.commit({ ...candidate, commit_id: randomUUID() })).status).toBe(WriteStatus.StorageFault);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  });

  it("合法Schema与hash的选量、预算、session、项目资源、目标及来源依赖篡改在持久化状态和重放拒绝", async () => {
    const env = await setup(true);
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      const edits: readonly ((copy: TitrationTargetDraft) => void)[] = [
        copy => { Reflect.set(progress(copy).transfer_progress!, "selected_steps", "23"); },
        copy => { Reflect.set(copy.changes[0].replacement.value.budgets[0]!, "reserved_steps", "23"); },
        copy => { Reflect.set(progress(copy), "reserved_steps", "23"); },
        copy => { Reflect.set(progress(copy), "vision_session_id", randomUUID()); },
        copy => {
          const resources = copy.changes[0].replacement.value.acceptance_resources!, project = resources.projects[0]!;
          Reflect.set(project.content, "notes", "different accepted project");
          Reflect.set(project, "content_hash", createHash("sha256").update(canonicalJson(project.content)).digest("hex"));
          expect(analyzeTaskAcceptanceResources(before.task.value.plan, before.task.value.snapshot, resources, createDefaultPlanLimits()).valid).toBe(true);
        },
        copy => { Reflect.set(progress(copy).transfer_progress!.location, "tube_id", 1); },
        copy => { Reflect.set(progress(copy).dependency_versions.sources[0]!, "inventory_version", 999); },
        copy => { Reflect.set(copy.payload, "expected_device_version", copy.payload.expected_device_version + 1); },
        copy => { Reflect.set(copy.payload, "parent_node_id", randomUUID()); },
      ];
      for (const edit of edits) {
        const forged = structuredClone(candidate); edit(forged); expect(createValidator(TitrationTargetDraftSchema)(forged).valid).toBe(true);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
      }
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.close(); }
  }, 60000);

  it("同版本读取副本伪造内容与依赖仍由持久化状态重算拒绝", async () => {
    const env = await setup();
    try {
      const before = views(env), input = env.current(), bytes = Buffer.from(env.files.bytes);
      Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" });
      Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1);
      Reflect.set(parent(input.task), "dependency_versions", intakeDependencyVersions(input.device, []));
      expect(input.task.version).toBe(before.task.version); expect(input.device.version).toBe(before.device.version);
      const forged = draft(env, input); expect(progress(forged).transfer_progress?.selected_steps).toBe("0");
      expect(createValidator(TitrationTargetDraftSchema)(forged).valid).toBe(true);
      expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); rejectReplay(env, forged);
      expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.close(); }
  });

  it("闭合Schema、错误父节点及本地任务模式拒绝", async () => {
    const env = await setup();
    try {
      const candidate = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const edit of [(copy: TitrationTargetDraft) => Reflect.set(copy.correlation, "unit_id", randomUUID()),
        (copy: TitrationTargetDraft) => Reflect.set(copy.payload, "inventory_id", fixtureId(41)),
        (copy: TitrationTargetDraft) => Reflect.set(copy.payload, "operation", "unsupported"),
        (copy: TitrationTargetDraft) => Reflect.set(copy, "changes", [...copy.changes, { entity_kind: EntityKind.Device, entity_id: before.device.entity_id,
          expected_version: before.device.version, replacement: before.device }])]) {
        const forged = structuredClone(candidate); edit(forged); expect(createValidator(TitrationTargetDraftSchema)(forged).valid).toBe(false);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
      }
      expect(() => prepareTitrationTargetCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: randomUUID(), transfer_node_id: randomUUID(), correlation: {} }))
        .toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
      const files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: null,
        storage_epoch: 1, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_local_task_commits: true });
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(files.bytes.byteLength).toBe(0);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.close(); }
  });

  it.each([false, true])("正式恢复保留已发布机械进度及零预算，旧候选和重构拒绝（已准备=%s）", async prepared => {
    const env = await setup();
    try {
      const stale = draft(env); if (prepared) expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Durable);
      const before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!;
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: before.task.value.progress, budgets: [{ used_steps: "0", reserved_steps: "0" }] });
      expect(task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
      const bytes = Buffer.from(files.bytes); expect((await writer.commit({ ...stale, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
      expect(() => draft(env, { ...env.current(), task, device })).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    } finally { await env.close(); }
  });
});
