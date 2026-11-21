import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { StandaloneCleanDriver } from "../../src/application/tasks/cleaning/clean-drivers.js";
import { StandaloneCleanDriverStatus as Status, StandaloneCleanDriverCode as Code } from "../../src/application/tasks/cleaning/standalone-clean-driver-execution.js";
import { completeStandaloneCleanTaskCommit } from "../../src/application/tasks/cleaning/standalone-clean-completion.js";
import { standaloneCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { StandaloneCleanPositionExecutor, StandaloneCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionCode, WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { standaloneCleanPumpSeed } from "../fixtures/standalone-clean-intake-pump.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup() {
  const seed = standaloneCleanPumpSeed(), { content_hash: _hash, ...snapshot } = seed.task.value.snapshot;
  const content = { ...snapshot, bindings: { ...snapshot.bindings, water_pump: fixtureId(44) }, actions: { ...snapshot.actions,
    standalone_clean: { ...snapshot.actions.standalone_clean, syringe_dispense: { delta_steps: -40000, speed_raw: 1431 }, water_dispense: { delta_steps: 9000, speed_raw: 1543 } } } };
  const env = await waterPositionRuntime(true, { accepted_only: true, prepare_valve: true, syringe_position: 0, water_position: 0 },
    { ...seed, task: { ...seed.task, value: { ...seed.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } });
  let clock = env.options.now(); const options = { ...env.options, now: () => clock, next_id: randomUUID }, driver = new StandaloneCleanDriver(options);
  const request = () => { const task = env.current().task; return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: task.value.action_ids[0]!, action_index: 0, node_id: fixtureId(331) }, correlation: {} }; };
  return { ...env, options, driver, driverRequest: request, setTime: (value: number) => { clock = value; } };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Runtime) {
  const reader = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(reader.readTask(current.task.entity_id)).toEqual(current.task); expect(reader.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(reader.readInventory(inventory.entity_id)).toEqual(inventory); } return reader;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function draft(env: Runtime) { return standaloneCleanPositionPolicy.prepareAdvance({ ...env.current(), now_ms: env.options.now(), parent_node_id: fixtureId(331) }, randomUUID(), { operation_id: randomUUID() }); }
describe("独立清洗Accepted原子启动", () => {
  it("Accepted空进度从首次推进完成两次循环与收尾，开始时间随Lift发布并完整重放", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), started = env.options.now(); expect(before.task.value).toMatchObject({ status: TaskStatus.Accepted, progress: null, started_at: null, task_version: 1 });
      let result = await env.driver.execute(env.driverRequest()), waits = 0;
      while (result.status === Status.Waiting) { waits++; expect(result.remaining_ms).toBe(73); env.setTime(Date.parse(result.deadline_at)); result = await env.driver.execute(env.driverRequest()); }
      expect(result.status).toBe(Status.Succeeded); expect(waits).toBe(2);
      const cleaned = views(env), taskRecords = records(env).filter(row => row.correlation.task_id === before.task.entity_id);
      expect(taskRecords[0].event_type).toBe(JournalEventType.TaskAccepted);
      expect(taskRecords[1]).toMatchObject({ event_type: JournalEventType.EffectCommitted, payload: { operation: SimulationEffectOperation.PositionAdvance,
        changes: [{ expected_version: 1, replacement: { version: 2, value: { task_version: 2, progress_seq: 1, status: TaskStatus.Running,
          started_at: new Date(started).toISOString(), updated_at: new Date(started).toISOString(), progress: { action: ActionType.Clean,
            stage: CleanStage.Lift, completed: false, node_id: fixtureId(331), node_index: 1, cycle_index: 0, cycle_count: 2 } } } }] } });
      expect(taskRecords[1].payload.changes).toHaveLength(1); expect(cleaned.task.value.progress).toMatchObject({ stage: CleanStage.Done, completed: false });
      expect(cleaned.task.value.started_at).toBe(new Date(started).toISOString()); expect(cleaned.task.value.budgets).toEqual(before.task.value.budgets);
      replay(env); const calls = submit.mock.calls.length;
      const complete = completeStandaloneCleanTaskCommit({ ...env.current(), now_ms: env.options.now() }, { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(complete)).status).toBe(WriteStatus.Durable); expect(env.current().task.value.status).toBe(TaskStatus.Succeeded);
      expect(submit).toHaveBeenCalledTimes(calls); expect(views(env).inventories).toEqual(cleaned.inventories); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("首个推进同步失败%s时保留Accepted，发布前零发送", async fail => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    let pending: ReturnType<StandaloneCleanDriver["execute"]> | undefined;
    try {
      const before = views(env), request = env.driverRequest(); env.files.beforeSync = async () => { entered.release(); await released.promise; }; env.files.throwSync = fail;
      pending = env.driver.execute(request); await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); env.files.beforeSync = null; released.release(); const result = await pending;
      if (fail) {
        expect(result).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.AdvanceNotDurable }); expect(views(env)).toEqual(before);
        expect(await env.driver.execute(request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).not.toHaveBeenCalled();
      } else { expect(result.status).toBe(Status.Waiting); expect(env.current().task.value.status).toBe(TaskStatus.Running); replay(env); }
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it("旧版本、错误动作和非法父节点在写入前拒绝，Accepted运动与查询拒绝", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), bytes = Buffer.from(env.files.bytes), request = env.driverRequest();
      for (const invalid of [{ ...request, expected_task_version: 2 }, { ...request, identity: { ...request.identity, action_id: randomUUID() } },
        { ...request, identity: { ...request.identity, node_id: "invalid" } }])
        expect(await env.driver.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new StandaloneCleanPositionExecutor(env.options).execute({ ...request, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
        reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() })).toMatchObject({ status: WaterPositionExecutionStatus.Rejected });
      expect(await new StandaloneCleanPositionQueryExecutor(env.options).execute({ ...request, unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(),
        position_operation_id: randomUUID(), position_commit_id: randomUUID() })).toMatchObject({ status: WaterPositionExecutionStatus.Rejected });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it("私存和合法哈希重放拒绝启动时间、循环、节点下标及依赖篡改", async () => {
    const env = await setup();
    try {
      const original = draft(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const change of [0, 1, 2, 3]) {
        const forged = structuredClone(original), progress = forged.changes[0].replacement.value.progress;
        if (progress?.action !== ActionType.Clean) throw new Error("Clean required.");
        if (change === 0) Reflect.set(forged.changes[0].replacement.value, "started_at", new Date(original.payload.now_ms - 1).toISOString());
        if (change === 1) Reflect.set(progress, "cycle_index", 1);
        if (change === 2) Reflect.set(progress, "node_index", 2);
        if (change === 3) Reflect.set(progress.dependency_versions, "device_state_version", 999);
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
        const reader = replay(env), boundary = reader.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = forged;
        const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
          prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
        expect(() => reader.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(reader.status().last_verified_boundary).toEqual(boundary); expect(reader.readTask(before.task.entity_id)).toEqual(before.task);
      }
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.Durable); const after = views(env); expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect((await env.writer.commit(original)).status).toBe(WriteStatus.AlreadyCommitted);
      expect((await env.writer.commit({ ...original, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
