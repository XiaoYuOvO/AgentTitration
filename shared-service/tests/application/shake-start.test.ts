import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { ShakeDriver } from "../../src/application/tasks/actions/shake-driver.js";
import { ShakeDriverCode, ShakeDriverStatus } from "../../src/application/tasks/actions/shake-driver-execution.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { shakeRuntime, shakeSegment } from "../fixtures/shake-runtime.js";

type Runtime = Awaited<ReturnType<typeof shakeRuntime>>;
const setup = () => shakeRuntime(60000, 0, false, true);
function request(env: Runtime) { const task = env.writer.readTask(env.input.task.entity_id)!; return { task_id: task.entity_id,
  expected_task_version: task.value.task_version, identity: { action_id: task.value.action_ids[0]!, action_index: 0, node_id: fixtureId(202) }, correlation: {} }; }
function views(env: Runtime) { return { task: env.writer.readTask(env.input.task.entity_id)!, device: env.writer.readDevice(env.input.device.entity_id)!,
  inventories: env.input.inventories.map(v => env.writer.readInventory(v.entity_id)) }; }
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Runtime) { const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), shakeSegment); return reader; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("振荡Accepted首次预留原子启动", () => {
  it("Accepted空进度直接完成两次往返，启动仅随首个预留发布并完整重放", async () => {
    const env = await setup(), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env); expect(before.task.value).toMatchObject({ status: TaskStatus.Accepted, progress: null, started_at: null, task_version: 1 });
      const result = await driver.execute(request(env)); expect(result.status).toBe(ShakeDriverStatus.Succeeded);
      expect(views(env).task.value).toMatchObject({ status: TaskStatus.Succeeded, started_at: new Date(1500).toISOString(),
        progress: { stage: ShakeStage.Done, completed: true, cycle_index: 2, origin_steps: 200 } });
      const taskRecords = records(env).filter(row => row.correlation.task_id === before.task.entity_id);
      expect(taskRecords[0].event_type).toBe(JournalEventType.TaskAccepted);
      expect(taskRecords[1]).toMatchObject({ event_type: JournalEventType.EffectCommitted, payload: { operation: SimulationEffectOperation.Position, phase: EffectCommitPhase.Reserve,
        changes: [{ expected_version: 1, replacement: { version: 2, value: { status: TaskStatus.Running, started_at: new Date(1500).toISOString(),
          progress: { stage: ShakeStage.Inspect, origin_steps: 200, cycle_index: 0, pending_unit_id: expect.any(String) }, inflight_unit: { node_id: fixtureId(202) } } } }, {}] } });
      expect(submit).toHaveBeenCalledTimes(4); expect(views(env).inventories).toEqual(before.inventories);
      expect(views(env).device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(views(env).task.value.budgets).toEqual(before.task.value.budgets);
      const reader = replay(env); expect(reader.readTask(before.task.entity_id)).toEqual(views(env).task); expect(reader.readDevice(before.device.entity_id)).toEqual(views(env).device);
    } finally { await env.port.close(); }
  }, 30000);
  it.each([false, true])("首个预留同步失败%s时保留Accepted，发布前无开始时间且零发送", async fail => {
    const env = await setup(), entered = gate(), released = gate(), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), initial = request(env);
      env.files.beforeSync = async () => { entered.release(); await released.promise; }; env.files.throwSync = fail;
      const pending = driver.execute(initial);
      await Promise.race([entered.promise, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); released.release(); const result = await pending;
      if (fail) {
        expect(result).toMatchObject({ status: ShakeDriverStatus.Blocked, code: WaterPositionExecutionCode.ReserveNotDurable }); expect(views(env)).toEqual(before);
        expect(await driver.execute(initial)).toMatchObject({ status: ShakeDriverStatus.Blocked, code: ShakeDriverCode.DriverBlocked }); expect(submit).not.toHaveBeenCalled();
      } else { expect(result.status).toBe(ShakeDriverStatus.Succeeded); expect(views(env).task.value.status).toBe(TaskStatus.Succeeded); expect(submit).toHaveBeenCalledTimes(4); }
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("Accepted旧版本和错误动作身份在首个写入前拒绝", async () => {
    const env = await setup(), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), submit = vi.spyOn(env.port, "submit");
    try {
      const initial = request(env), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...initial, expected_task_version: 2 }, { ...initial, identity: { ...initial.identity, action_id: randomUUID() } }])
        expect(await driver.execute(invalid)).toMatchObject({ status: ShakeDriverStatus.Rejected, code: ShakeDriverCode.InvalidState });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 30000);
});
