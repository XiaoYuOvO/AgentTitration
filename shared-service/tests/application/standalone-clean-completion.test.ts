import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { completeStandaloneCleanTaskCommit, StandaloneCleanPostLiftExecutor } from "../../src/application/tasks/cleaning/standalone/index.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/index.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/transfer/index.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanPostLiftRuntime } from "../fixtures/standalone-clean-lift-after.js";

async function setup(independent = true, following = false, at_done = true) {
  const env = await standaloneCleanPostLiftRuntime(independent, true, false, following);
  try { if (at_done && (await new StandaloneCleanPostLiftExecutor(env.options).execute(env.request())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Final lift required."); return env; }
  catch (error) { await env.port.close(); throw error; }
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function identity() { return { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), correlation: {} }; }
function draft(env: Runtime) { return completeStandaloneCleanTaskCommit(env.current(), identity()); }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("独立清洗父动作收尾", () => {
  it.each([[false, false], [true, false], [true, true]])("来源独立 %s，存在后续动作 %s：实际两次清洗后零发送完成并完整重放", async (independent, following) => {
    const env = await setup(independent, following);
    try {
      const before = views(env), original = draft(env), submit = vi.spyOn(env.port, "submit");
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable); expect(submit).not.toHaveBeenCalled();
      const after = views(env), record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
      expect(record.event_id).toBe(original.payload.completion_event_id); expect(record.payload.action_result.progress).toMatchObject({ action: ActionType.Clean,
        stage: CleanStage.Done, completed: true, cycle_index: 1, cycle_count: 2, node_index: 17, node_id: fixtureId(331), pending_unit_id: null });
      expect(record.payload.action_result.evidence_ids).toEqual([record.event_id]);
      expect(after.task.value).toMatchObject({ status: following ? TaskStatus.Running : TaskStatus.Succeeded, action_index: following ? 1 : 0,
        finished_at: following ? null : original.payload.action_result.completed_at });
      if (following) expect(after.task.value.progress).toBeNull(); else expect(after.task.value.progress).toEqual(original.payload.action_result.progress);
      expect(original.payload.action_result.progress.dependency_versions).toEqual(parallelPumpDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.device.value.liquid_path).toMatchObject({ last_completed_action: { action: ActionType.Clean, action_id: original.correlation.action_id, event_id: record.event_id }, skip_basis: null });
      expect(after.device.value.liquid_path.invalidated_by).toBeNull();
      expect(after.device.value.liquid_path.last_source).toBeNull();
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(original)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
      expect(() => draft(env)).toThrow(); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("等效清洗按实际完成的循环数签发依据", async () => {
    const env = await setup();
    try {
      const input = env.current(), { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
      for (const cycles of [2, 3]) {
        const actions = { ...snapshot.actions, pre_clean: { ...snapshot.actions.standalone_clean, cycles } }, content = { ...snapshot, actions };
        const frozen = { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") };
        const task = { ...input.task, value: { ...input.task.value, snapshot: frozen } };
        const commit = completeStandaloneCleanTaskCommit({ ...input, task }, identity());
        const path = commit.changes[1].replacement.value.liquid_path;
        expect(path.skip_basis).toEqual(cycles === 2 ? { kind: CleanSkipBasisKind.StandaloneCleanCompleted, action: ActionType.Clean,
          cycle_count: 2, liquid_path_version: path.version, snapshot_hash: frozen.content_hash, evidence_ids: [commit.payload.completion_event_id] } : null);
      }
    } finally { await env.port.close(); }
  }, 60000);
  it("未抬针、未完成循环、非空、错高度、泵停止未知及 WATER 依赖失配拒绝", async () => {
    const env = await setup(true, false, false);
    try {
      expect(() => draft(env)).toThrow();
      expect((await new StandaloneCleanPostLiftExecutor(env.options).execute(env.request())).status).toBe(WaterPositionExecutionStatus.Succeeded);
      for (const change of [0, 1, 2, 3, 4]) {
        const input = structuredClone(env.current());
        if (change === 0) Reflect.set(input.task.value.progress!, "cycle_index", 0);
        if (change === 1) Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
        if (change === 2) Reflect.set(input.device.value.resources.Z.position, "value", 1);
        if (change === 3) Reflect.set(input.device.value.resources.WATER, "stopped", createActionContext().device.value.resources.WATER.stopped);
        if (change === 4) Reflect.set(input.task.value.progress!.dependency_versions.resource_versions, DeviceResource.Water, 999);
        expect(() => completeStandaloneCleanTaskCommit(input, identity())).toThrow();
      }
    } finally { await env.port.close(); }
  }, 60000);
  it("清洗完成绑定完成事件，重复提交保持已发布状态", async () => {
    const env = await setup(true, true);
    try {
      const original = draft(env), bytes = Buffer.from(env.files.bytes), before = views(env);
      const source = replay(env, bytes, before), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = original;
      expect(() => env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
        event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() })).toThrow();
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable);
      expect((await env.writer.commit(completeStandaloneCleanTaskCommit({ ...before, now_ms: original.payload.now_ms }, identity()))).status).toBe(WriteStatus.Rejected); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保持任务与设备原值，刷盘后同时发布", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = views(env), original = draft(env); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(original); await Promise.race([entered.promise, pending.then(() => { throw new Error("Completion sync required."); })]);
      expect(views(env)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("同步失败保留未完成 Done、原液路与库存", async () => {
    const env = await setup();
    try {
      const before = views(env), original = draft(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected clean completion failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复后拒绝旧收尾，保留恢复后的任务与设备", async () => {
    const env = await setup();
    try {
      const original = draft(env), before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect((await writer.commit(original)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
