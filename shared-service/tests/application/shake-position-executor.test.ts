import { describe, expect, it } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { PositionExecutionRequest } from "../../src/application/tasks/primitives/position-execution.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { shakeRuntime as setup, shakeSegment as segment } from "../fixtures/shake-runtime.js";

type Environment = Awaited<ReturnType<typeof setup>>;
function request(env: Environment, ordinal = 1): PositionExecutionRequest<ActionType.Shake> {
  const task = env.writer.readTask(env.input.task.entity_id)!;
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) },
    execution_identity: { unit_id: fixtureId(12200 + ordinal), operation_id: fixtureId(12300 + ordinal) },
    reserve_commit_id: fixtureId(12400 + ordinal), settle_commit_id: fixtureId(12500 + ordinal), correlation: {} };
}
function motions(env: Environment) {
  return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line))
    .filter(record => record.event_type === "send_intent" && record.payload.command.operation === "RMOVE");
}
function replay(env: Environment) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), segment);
  expect(reader.readTask(env.input.task.entity_id)).toEqual(env.writer.readTask(env.input.task.entity_id));
  expect(reader.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("振荡正式单元发送链", () => {
  it("模拟Pico连续两次往返保存原事实与固定起点，停留推进不派发运动", async () => {
    const env = await setup();
    try {
      const initial = env.writer.readDevice(env.input.device.entity_id)!, inventories = env.input.inventories.map(v => env.writer.readInventory(v.entity_id));
      for (let cycle = 0; cycle < 2; cycle++) {
        expect((await env.actor.execute(request(env, cycle * 2 + 1))).status).toBe(Status.Succeeded);
        const task = env.writer.readTask(env.input.task.entity_id)!, progress = task.value.progress;
        if (progress?.action !== ActionType.Shake || !progress.deadline_at) throw new Error("Dwell required.");
        expect(progress).toMatchObject({ stage: ShakeStage.Dwell, cycle_index: cycle, origin_steps: 200 });
        const deadline = Date.parse(progress.deadline_at), motionCount = motions(env).length, { task_id, expected_task_version, identity, correlation } = request(env);
        const advance = { task_id, expected_task_version, identity, correlation, commit_id: fixtureId(12600 + cycle), operation_id: fixtureId(12700 + cycle) };
        env.setClock(deadline - 1); expect((await env.actor.advance(advance)).status).toBe(Status.Rejected);
        expect(env.actor.status().blocked).toBe(false); expect(motions(env)).toHaveLength(motionCount);
        const device = env.writer.readDevice(env.input.device.entity_id);
        env.setClock(deadline); expect((await env.actor.advance(advance)).status).toBe(Status.Succeeded);
        expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(device); expect(motions(env)).toHaveLength(motionCount);
        expect((await env.actor.execute(request(env, cycle * 2 + 2))).status).toBe(Status.Succeeded);
      }
      expect(motions(env).map(record => record.payload.command.params.delta_steps)).toEqual([100, -100, 100, -100]);
      const final = env.writer.readDevice(env.input.device.entity_id)!;
      expect(final.value.resources.RACK).toMatchObject({ resource_version: 10, position: { value: 200 }, board_position: { value: 0 }, stopped: { value: true } });
      expect(final.value.platform_version).toBe(initial.value.platform_version); expect(final.value.liquid_path).toEqual(initial.value.liquid_path);
      expect(env.writer.readTask(env.input.task.entity_id)?.value).toMatchObject({ status: "running", inflight_unit: null,
        progress: { stage: ShakeStage.Done, completed: true, cycle_index: 2, origin_steps: 200 } });
      expect((await env.actor.execute(request(env, 5))).status).toBe(Status.Rejected); expect(motions(env)).toHaveLength(4);
      expect(env.input.inventories.map(v => env.writer.readInventory(v.entity_id))).toEqual(inventories); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("旧版本和节点不发送，预留同步前拒绝并发且不派发", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const valid = request(env);
      for (const invalid of [{ ...valid, expected_task_version: 1 }, { ...valid, identity: { ...valid.identity, node_id: fixtureId(12999) } }]) {
        expect((await env.actor.execute(invalid)).status).toBe(Status.Rejected);
      }
      expect(motions(env)).toHaveLength(0);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.actor.execute(valid); await entered.promise;
      expect(motions(env)).toHaveLength(0); expect(await env.actor.execute(valid)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(motions(env)).toHaveLength(1);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("预留同步失败不向Pico发送并阻塞实例", async () => {
    const env = await setup();
    try {
      env.files.throwSync = true;
      expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(motions(env)).toHaveLength(0);
      expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("Pico原始UNKNOWN保留在途与未知候选，重复执行不重发", async () => {
    const env = await setup(1);
    try {
      expect((await env.actor.execute(request(env))).status).toBe(Status.Blocked);
      expect(env.writer.readTask(env.input.task.entity_id)?.value.inflight_unit).not.toBeNull();
      expect(env.writer.readDevice(env.input.device.entity_id)?.value.resources.RACK.position).toMatchObject({ knowledge: "unknown", candidate: { value: 200 } });
      expect(motions(env)).toHaveLength(1);
      expect(await env.actor.execute(request(env, 2))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(motions(env)).toHaveLength(1);
      expect(env.files.bytes.toString("utf8")).toContain('"result_code":"UNKNOWN"'); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
});
