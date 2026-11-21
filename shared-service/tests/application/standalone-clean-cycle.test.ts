import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareStandaloneCleanCycle } from "../../src/application/tasks/cleaning/standalone-clean-cycle.js";
import { StandaloneCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { StandaloneCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { StandaloneCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { StandaloneCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { StandaloneCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanParallelPumpRuntime } from "../fixtures/standalone-clean-parallel-pump.js";

async function setup(independent = true) {
  const env = await standaloneCleanParallelPumpRuntime(independent);
  try { if ((await new StandaloneCleanParallelPumpExecutor(env.options).execute(env.request())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("First parallel required."); return env; }
  catch (error) { await env.port.close(); throw error; }
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function input(env: Runtime) { return { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) }; }
function draft(env: Runtime) { return prepareStandaloneCleanCycle(input(env), randomUUID(), { operation_id: randomUUID() }); }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: input(env).inventories }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory); return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("独立清洗循环交接", () => {
  it.each([false, true])("来源独立 %s 时零发送交接并实际完成第二次液路循环", async independent => {
    const env = await setup(independent);
    try {
      const before = views(env), original = draft(env), submit = vi.spyOn(env.port, "submit");
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable); expect(submit).not.toHaveBeenCalled();
      const next = views(env); expect(next.task.value.progress).toMatchObject({ stage: CleanStage.IntakeValve, cycle_index: 1, cycle_count: 2, node_index: 10 });
      expect(next.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(next.device,
        before.task.value.progress!.dependency_versions.sources.filter(value => value.source_id === before.task.value.snapshot.bindings.syringe_clean))); expect(next.device).toEqual(before.device); expect(next.inventories).toEqual(before.inventories);
      const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(original)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(bytes);
      expect((await new StandaloneCleanIntakeValveExecutor(env.options).execute(env.request())).status).toBe(WaterValveExecutionStatus.Succeeded);
      expect((await new StandaloneCleanIntakePumpExecutor(env.options).execute(env.request())).status).toBe(WaterPumpExecutionStatus.Succeeded);
      const filled = env.current().task.value.progress; if (filled?.action !== ActionType.Clean || !filled.deadline_at) throw new Error("Second deadline required.");
      const end = Date.parse(filled.deadline_at), last = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
      expect(end).toBe(last.payload.now_ms + 73); expect(end).not.toBe(env.deadline);
      const wait = new StandaloneCleanWaitExecutor({ ...env.options, now: () => end - 1 }), request = { ...env.cursor(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} };
      expect(await wait.execute(request)).toMatchObject({ status: CleanWaitStatus.Waiting, remaining_ms: 1 });
      expect((await new StandaloneCleanWaitExecutor({ ...env.options, now: () => end }).execute(request)).status).toBe(CleanWaitStatus.Succeeded);
      expect((await new StandaloneCleanDispenseValveExecutor(env.options).execute(env.request())).status).toBe(WaterValveExecutionStatus.Succeeded);
      expect((await new StandaloneCleanParallelPumpExecutor(env.options).execute(env.request())).status).toBe(WaterPumpExecutionStatus.Succeeded);
      expect(submit).toHaveBeenCalledTimes(4); const after = views(env);
      expect(after.task.value.progress).toMatchObject({ stage: CleanStage.LiftAfter, cycle_index: 1, cycle_count: 2, node_index: 15 });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" } } });
      const water = env.writer.readInventory(after.task.value.snapshot.bindings.water_pump), clean = env.writer.readInventory(after.task.value.snapshot.bindings.syringe_clean);
      expect(water?.value).toMatchObject({ remaining: { numerator: independent ? "99685000" : "97685000", denominator: "1" }, reserved: { numerator: "1", denominator: "3" } });
      if (independent) expect(clean?.value.remaining).toEqual({ numerator: "98000000", denominator: "1" });
      expect(() => draft(env)).toThrow(); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("失配清洗库存版本拒绝循环和后续取液准备", async () => {
    const env = await setup();
    try {
      const current = input(env), clean_id = current.task.value.snapshot.bindings.syringe_clean;
      const changed = { ...current, inventories: current.inventories.map(value => value.entity_id === clean_id ? { ...value, version: value.version + 1 } : value) };
      expect(() => prepareStandaloneCleanCycle(changed, randomUUID(), { operation_id: randomUUID() })).toThrow();
      expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable);
      expect((await new StandaloneCleanIntakeValveExecutor(env.options).execute(env.request())).status).toBe(WaterValveExecutionStatus.Succeeded);
      const request = env.request(), inventory = env.writer.readInventory(clean_id)!;
      const inventoryRead = vi.spyOn(env.writer, "readInventory").mockReturnValueOnce({ ...inventory, version: inventory.version + 1 });
      expect(await new StandaloneCleanIntakePumpExecutor(env.options).execute(request)).toMatchObject({ status: WaterPumpExecutionStatus.Rejected }); inventoryRead.mockRestore();
      expect((await new StandaloneCleanIntakePumpExecutor(env.options).execute(request)).status).toBe(WaterPumpExecutionStatus.Succeeded);
    } finally { await env.port.close(); }
  }, 60000);
  it("后续取液阀和取液泵在发送前拒绝空、多项或失配来源，同一实例可继续", async () => {
    const env = await setup();
    try {
      expect((await env.writer.commit(draft(env))).status).toBe(WriteStatus.Durable); const submit = vi.spyOn(env.port, "submit");
      for (const actor of [new StandaloneCleanIntakeValveExecutor(env.options), new StandaloneCleanIntakePumpExecutor(env.options)]) {
        const request = env.request(), before = views(env), calls = submit.mock.calls.length;
        for (const kind of [0, 1, 2]) {
          const task = structuredClone(before.task), sources = task.value.progress!.dependency_versions.sources;
          if (kind === 0) Reflect.set(task.value.progress!.dependency_versions, "sources", []);
          else if (kind === 1) Reflect.set(task.value.progress!.dependency_versions, "sources", [...sources, { ...sources[0]!, source_id: fixtureId(799), inventory_id: fixtureId(799) }]);
          else Reflect.set(sources[0]!, "source_id", fixtureId(799));
          const taskRead = vi.spyOn(env.writer, "readTask").mockReturnValueOnce(task);
          expect(await actor.execute(request)).toMatchObject({ status: WaterPumpExecutionStatus.Rejected }); taskRead.mockRestore();
          expect(actor.status().blocked).toBe(false); expect(submit).toHaveBeenCalledTimes(calls); expect(views(env)).toEqual(before);
        }
        expect((await actor.execute(request)).status).toBe(WaterPumpExecutionStatus.Succeeded);
      }
    } finally { await env.port.close(); }
  }, 60000);
  it("私存及合法哈希重放拒绝循环、次数、阶段及来源篡改", async () => {
    const env = await setup();
    try {
      const original = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const field of ["cycle_index", "cycle_count", "stage", "source_version"] as const) {
        const forged = structuredClone(original), progress = forged.changes[0].replacement.value.progress!;
        if (field === "source_version") Reflect.set(progress.dependency_versions.sources[0]!, field, progress.dependency_versions.sources[0]!.source_version + 1);
        else Reflect.set(progress, field, field === "cycle_index" ? 0 : field === "cycle_count" ? 3 : CleanStage.DispenseValve);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
        const source = replay(env, bytes, before), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = forged;
        const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
          event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
        expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      }
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("循环同步前保持 LiftAfter，刷盘后才发布新循环", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = views(env), original = draft(env); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.writer.commit(original); await Promise.race([entered.promise, pending.then(() => { throw new Error("Cycle sync required."); })]);
      expect(views(env)).toEqual(before); released.release(); expect((await pending).status).toBe(WriteStatus.Durable); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("同步失败保留 LiftAfter 和全部库存", async () => {
    const env = await setup();
    try {
      const before = views(env), original = draft(env); env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected standalone cycle failure.", write_outcome: WriteOutcome.Uncertain };
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.StorageFault); expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  }, 60000);
  it("正式恢复中断任务后拒绝旧循环提交", async () => {
    const env = await setup();
    try {
      const original = draft(env), before = views(env), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id), bytes = Buffer.from(files.bytes), recovered = before.inventories.map(value => writer.readInventory(value.entity_id));
      expect(task?.value.status).toBe(TaskStatus.Interrupted);
      expect(writer.readInventory(before.task.value.snapshot.bindings.water_pump)?.value).toMatchObject({ knowledge: StateCertainty.Unknown,
        reserved: { numerator: "1", denominator: "3" }, candidate: { remaining: { numerator: "99842500", denominator: "1" } }, unresolved_effects: [] });
      expect(writer.readInventory(before.task.value.snapshot.bindings.syringe_clean)).toEqual(before.inventories.find(value => value.entity_id === before.task.value.snapshot.bindings.syringe_clean));
      expect((await writer.commit(original)).status).toBe(WriteStatus.Rejected); expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(files.bytes).toEqual(bytes);
      expect(before.inventories.map(value => writer.readInventory(value.entity_id))).toEqual(recovered);
    } finally { await env.port.close(); }
  }, 60000);
});
