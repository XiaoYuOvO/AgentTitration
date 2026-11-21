import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { CleanWaitExecutor, CleanWaitCode as Code, CleanWaitStatus as Status } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { StandaloneCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { prepareStandaloneCleanWait } from "../../src/application/tasks/cleaning/standalone-clean-wait.js";
import { prepareCleanWaitCommit } from "../../src/application/tasks/cleaning/clean-wait-factory.js";
import { CleanWaitDecisionKind } from "../../src/application/tasks/cleaning/clean-wait.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { standaloneCleanIntakePumpRuntime } from "../fixtures/standalone-clean-intake-pump.js";

async function setup() {
  const env = await standaloneCleanIntakePumpRuntime();
  try {
    if ((await env.pump.execute(env.pumpRequest())).status !== WaterPumpExecutionStatus.Succeeded) throw new Error("Intake required.");
    const progress = env.current().task.value.progress;
    if (progress?.action !== ActionType.Clean || progress.deadline_at === null) throw new Error("Deadline required.");
    const end = Date.parse(progress.deadline_at);
    const request = () => ({ ...env.cursor(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
    const input = (now_ms: number) => ({ ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!), now_ms });
    return { ...env, end, waitRequest: request, waitInput: input };
  } catch (error) { await env.port.close(); throw error; }
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } return source;
}
function draft(env: Runtime) {
  const request = env.waitRequest(), decision = prepareStandaloneCleanWait(env.waitInput(env.end), request.commit_id, { operation_id: request.operation_id });
  if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due draft required."); return decision.draft;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("独立清洗原期限等待", () => {
  it("实际取液后期限前零写入，精确到期零发送推进并完整重放", async () => {
    const env = await setup();
    try {
      let now_ms = env.end - 1; const actor = new StandaloneCleanWaitExecutor({ ...env.options, now: () => now_ms });
      const request = env.waitRequest(), before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(await new CleanWaitExecutor({ ...env.options, now: () => env.end }).execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await actor.execute(request)).toEqual({ status: Status.Waiting, deadline_at: new Date(env.end).toISOString(), remaining_ms: 1 });
      expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      now_ms = env.end; expect((await actor.execute(request)).status).toBe(Status.Succeeded);
      const after = views(env);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Clean, stage: CleanStage.DispenseValve,
        deadline_at: null, node_index: 7, node_id: fixtureId(331), cycle_index: 0, cycle_count: 2, pending_unit_id: null } });
      expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress?.dependency_versions);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("旧版本和节点普通拒绝，内容与库存依赖失配拒绝", async () => {
    const env = await setup();
    try {
      const actor = new StandaloneCleanWaitExecutor({ ...env.options, now: () => env.end }), request = env.waitRequest(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(599) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      for (const content of [false, true]) {
        const input = structuredClone(env.waitInput(env.end));
        if (content) Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
        else Reflect.set(input.inventories.find(value => value.entity_id === input.task.value.snapshot.bindings.syringe_clean)!, "version", 999);
        expect(() => prepareStandaloneCleanWait(input, randomUUID(), { operation_id: randomUUID() })).toThrow();
      }
      expect(actor.status().blocked).toBe(false); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("准备阶段期限或库存失配普通拒绝，同一实例恢复前提后可继续", async () => {
    const env = await setup(); let invalidDeadline = true, invalidInventory = false;
    try {
      const before = views(env), bytes = Buffer.from(env.files.bytes), request = env.waitRequest();
      const actor = new StandaloneCleanWaitExecutor({ ...env.options, now: () => env.end, store: {
        readTask(id) {
          const task = env.writer.readTask(id), progress = task?.value.progress;
          return invalidDeadline && task && progress?.action === ActionType.Clean
            ? { ...task, value: { ...task.value, progress: { ...progress, deadline_at: null } } } : task;
        },
        readInventory(id) { const inventory = env.writer.readInventory(id); return invalidInventory && inventory ? { ...inventory, version: inventory.version + 1 } : inventory; },
        readDevice: env.writer.readDevice.bind(env.writer), commit: env.writer.commit.bind(env.writer),
      } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); invalidDeadline = false; invalidInventory = true;
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      invalidInventory = false; expect((await actor.execute(request)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("私存提前推进与阶段篡改拒绝，原候选同内容重试不追加", async () => {
    const env = await setup();
    try {
      const original = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const early of [false, true]) {
        const forged = structuredClone(original);
        if (early) Reflect.set(forged.payload, "now_ms", env.end - 1);
        else Reflect.set(forged.changes[0].replacement.value.progress!, "stage", CleanStage.LiftAfter);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      }
      expect(prepareCleanWaitCommit(env.waitInput(env.end), original.commit_id, original.correlation)).toMatchObject({ kind: CleanWaitDecisionKind.Advance, draft: original });
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable); const after = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(after); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保留原期限及旧任务，忙碌调用拒绝，刷盘后才发布", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = views(env), actor = new StandaloneCleanWaitExecutor({ ...env.options, now: () => env.end });
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = actor.execute(env.waitRequest()); await Promise.race([entered.promise, pending.then(() => { throw new Error("Wait did not reach sync."); })]);
      expect(views(env)).toEqual(before); expect(await actor.execute(env.waitRequest())).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("等待同步失败保留 Settle 和原期限并阻塞实例", async () => {
    const env = await setup();
    try {
      const before = views(env), actor = new StandaloneCleanWaitExecutor({ ...env.options, now: () => env.end });
      env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected wait failure.", write_outcome: WriteOutcome.Uncertain };
      expect(await actor.execute(env.waitRequest())).toMatchObject({ status: Status.Blocked, code: Code.CommitNotDurable });
      expect(views(env)).toEqual(before); expect(await actor.execute(env.waitRequest())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("恢复中断已完成取液的任务，原等待候选拒绝", async () => {
    const env = await setup();
    try {
      const original = draft(env), source = replay(env), before = views(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ recovery_event_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id); expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, progress: { stage: CleanStage.Settle, deadline_at: new Date(env.end).toISOString() } });
      const bytes = Buffer.from(files.bytes); expect((await writer.commit(original)).status).toBe(WriteStatus.Rejected);
      expect(writer.readTask(before.task.entity_id)).toEqual(task); expect(files.bytes).toEqual(bytes);
      expect(before.inventories.map(value => value && writer.readInventory(value.entity_id))).toEqual(before.inventories);
    } finally { await env.port.close(); }
  }, 60000);
});
