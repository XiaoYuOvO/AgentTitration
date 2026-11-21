import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { completeStandaloneCleanTaskCommit } from "../../src/application/tasks/cleaning/standalone-clean-completion.js";
import { StandaloneCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanLiftAfterRuntime } from "../fixtures/standalone-clean-lift-after.js";

async function setup(independent = true, following = false, at_done = true) {
  const env = await standaloneCleanLiftAfterRuntime(independent, true, false, following);
  try { if (at_done && (await new StandaloneCleanLiftAfterExecutor(env.options).execute(env.request())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Final lift required."); return env; }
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
      expect(after.device.value.liquid_path.invalidated_by).toEqual(before.device.value.liquid_path.invalidated_by);
      expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(original)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
      expect(() => draft(env)).toThrow(); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("未抬针、未完成循环、非空、错高度、泵停止未知及 WATER 依赖失配拒绝", async () => {
    const env = await setup(true, false, false);
    try {
      expect(() => draft(env)).toThrow();
      expect((await new StandaloneCleanLiftAfterExecutor(env.options).execute(env.request())).status).toBe(WaterPositionExecutionStatus.Succeeded);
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
  it("私存及合法哈希重放拒绝结果、设备完成动作、推进及来源篡改", async () => {
    const env = await setup(true, true);
    try {
      const original = draft(env), bytes = Buffer.from(env.files.bytes), before = views(env);
      for (const change of [0, 1, 2, 3]) {
        const forged = structuredClone(original);
        if (change === 0) Reflect.set(forged.payload.action_result, "completed_at", new Date(original.payload.now_ms + 1).toISOString());
        if (change === 1) Reflect.set(forged.changes[1].replacement.value.liquid_path.last_completed_action!, "action", ActionType.Water);
        if (change === 2) Reflect.set(forged.changes[0].replacement.value, "action_index", 0);
        if (change === 3) Reflect.set(forged.payload.action_result.progress.dependency_versions.sources[0]!, "source_version", 999);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
        const source = replay(env, bytes, before), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = forged;
        const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
          event_id: forged.payload.completion_event_id, service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
        expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      }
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
