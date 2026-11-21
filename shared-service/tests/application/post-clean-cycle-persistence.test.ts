import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddPostCleanCycleDraftSchema } from "../../../contracts/src/add-lifecycle-commit.js";
import type { AddPostCleanCycleDraft } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { PostCleanLiftAfterExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { postCleanCycleRuntime as setup } from "../fixtures/post-clean-cycle.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2); for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function rejectReplay(env: Runtime, candidate: AddPostCleanCycleDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("后置多循环连续执行与持久化", () => {
  it.each([{ independent: false, cycles: 2 }, { independent: true, cycles: 3 }])("共用或独立来源 $independent 连续 $cycles 次后才抬针", async ({ independent, cycles }) => {
    const env = await setup(independent, cycles), submit = vi.spyOn(env.port, "submit");
    try {
      const original = views(env), z = original.device.value.resources.Z.position;
      for (let index = 1; index < cycles; index += 1) {
        const before = views(env), sent = submit.mock.calls.length, candidate = env.cycleCandidate();
        expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
        const next = views(env); expect(next.task.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false, clean_progress: { stage: CleanStage.IntakeValve, cycle_index: index, cycle_count: cycles } });
        expect(next.device).toEqual(before.device); expect(next.inventories).toEqual(before.inventories); expect(next.task.value.budgets).toEqual(before.task.value.budgets); expect(submit.mock.calls).toHaveLength(sent);
        await env.runCycle(); expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.LiftAfter, cycle_index: index } });
        expect(env.current().device.value.resources.Z.position).toEqual(z);
      }
      const beforeLift = views(env); expect((await new PostCleanLiftAfterExecutor(env.options).execute(env.request())).status).toBe(Status.Succeeded);
      const after = views(env); expect(after.task.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false, delivered_steps: "100", clean_progress: { stage: CleanStage.Done, cycle_index: cycles - 1 } });
      expect(after.task.value.budgets).toEqual(original.task.value.budgets); expect(after.inventories).toEqual(beforeLift.inventories); expect(after.device.value.resources.Z.position.value).toBe(0);
      const clean_id = after.task.value.snapshot.bindings.syringe_clean, water_id = after.task.value.snapshot.bindings.water_pump;
      const remaining = (id: string) => { const stock = env.writer.readInventory(id); if (stock?.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required."); return stock.value.remaining; };
      expect(remaining(clean_id)).toEqual({ numerator: String(100000000 - cycles * (independent ? 250000 : 372500)), denominator: "1" });
      if (independent) expect(remaining(water_id)).toEqual({ numerator: String(100000000 - cycles * 122500), denominator: "1" });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(cycles * 7000);
      expect(after.task.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      expect(submit.mock.calls.filter(call => call[0].command.operation === NativeOperation.MoveZ)).toHaveLength(1);
      expect(submit.mock.calls.filter(call => call[0].command.operation === NativeOperation.MoveXy)).toHaveLength(0); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("下标、总次数、预算、来源、阶段和库存版本篡改均拒绝私存及合法哈希重放", async () => {
    const env = await setup(true), validate = createValidator(AddPostCleanCycleDraftSchema, true), cases: { draft: AddPostCleanCycleDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [];
    try {
      const candidate = env.cycleCandidate();
      for (const kind of [0, 1, 2, 3, 4, 5]) {
        await env.command({ operation: NativeOperation.Ping, params: {} });
        const forged = structuredClone(candidate), task = forged.changes[0].replacement.value, progress = task.progress;
        if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Post-clean required.");
        expect(kind === 0 ? Reflect.set(progress.clean_progress, "cycle_index", 2) : kind === 1 ? Reflect.set(progress.clean_progress, "cycle_count", 3)
          : kind === 2 ? Reflect.set(task.budgets[0]!, "used_steps", "99") : kind === 3 ? Reflect.set(progress.dependency_versions.sources[0]!, "source_version", 2)
            : kind === 4 ? Reflect.set(progress.clean_progress, "stage", CleanStage.Done) : Reflect.set(forged.payload, "expected_inventory_version", forged.payload.expected_inventory_version + 1)).toBe(true);
        expect(validate(forged).valid).toBe(true); const current = views(env), bytes = Buffer.from(env.files.bytes);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(current); expect(env.files.bytes).toEqual(bytes); cases.push({ draft: forged, bytes, current });
      }
      expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("循环提交同步前保留原任务，零发送后原子发布下一次", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try { const before = views(env), candidate = env.cycleCandidate(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(candidate); await Promise.race([entered.promise, pending.then(result => { throw new Error(`Cycle did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 1 } }); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("循环同步失败保留原 LiftAfter、库存和预算", async () => {
    const env = await setup();
    try { const before = views(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected cycle sync failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(env.cycleCandidate())).status).not.toBe(WriteStatus.Durable); expect(env.writer.status().fault).not.toBeNull(); expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断任务并拒绝旧循环候选", async () => {
    const env = await setup(true);
    try { const before = views(env), candidate = env.cycleCandidate(), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), device = writer.readDevice(before.device.entity_id), bytes = Buffer.from(files.bytes);
      expect(task?.value.status).toBe(TaskStatus.Interrupted); expect(task?.value.budgets).toEqual(before.task.value.budgets);
      expect((await writer.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(writer.readDevice(before.device.entity_id)).toEqual(device); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
});
