import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { PositionExecutionRequest } from "../../src/application/tasks/position-execution.js";
import { ShakePositionExecutor } from "../../src/application/tasks/shake-position-executor.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/water-position-execution.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { DeviceTicketStatus, SynchronizationStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createShakePositionContext } from "../fixtures/shake-position.js";
import { waterPositionBinding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const segment = fixtureId(12100), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
async function setup(timeout_ms = 60000) {
  const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, service_instance_id: waterPositionBinding.service_instance_id,
    segment_id: segment, enable_simulation_commits: true });
  const policy = new JournalDevicePolicy({ writer, service_instance_id: waterPositionBinding.service_instance_id });
  const port = createDevicePort({ registry: createNativeCommandRegistry(), policy, ack_timeout_ms: 2000,
    transport: createSimulatedByteTransport({ worker_entry: new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url), operation_delay_ms: 20 }) });
  try {
    const base = createShakePositionContext(), { content_hash: _hash, ...content } = base.task.value.snapshot;
    const next = { ...content, resource_profiles: { ...content.resource_profiles, RACK: { ...content.resource_profiles.RACK, operation_timeout_ms: timeout_ms } } };
    const snapshot = { ...next, content_hash: hash(next) }, snapshot_refs = { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) };
    async function management(command: NativeCommandDescription) {
      const operation_id = randomUUID(), correlation = { operation_id }, ticket = port.submit({ operation_id, unit_id: null, command, correlation,
        resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Management registration unavailable.");
      expect((await policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.result_code !== TerminalCode.Ok) throw new Error("Management terminal unavailable.");
      return terminal.result;
    }
    const sync = await port.synchronize();
    if (sync.status !== SynchronizationStatus.Synchronized) throw new Error("Synchronized fixture required.");
    await management({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Rack, position_steps: 200, resource_version: 1 } });
    const system = await management({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || !("state_version" in system.payload)) throw new Error("SYSTEM required.");
    const armed = await management({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
    if (armed.operation !== NativeOperation.Arm) throw new Error("ARM required.");
    const rack = base.device.value.resources.RACK;
    const input = await seedWaterPosition(writer, { ...base, task: { ...base.task, value: { ...base.task.value, snapshot } },
      device: { ...base.device, value: { ...base.device.value, communication_generation: sync.communication_generation,
        protocol_state_version: armed.payload.state_version, resources: { ...base.device.value.resources, RACK: { ...rack, board_position: { ...rack.board_position, value: 0 } } } } } });
    let clock = 1500;
    const actor = new ShakePositionExecutor({ store: writer, device: port, recorder: policy, authorization: () => policy.authorization(),
      service_instance_id: waterPositionBinding.service_instance_id, device_id: input.device.entity_id, snapshot_refs, now: () => clock });
    return { files, writer, port, actor, input, setClock: (now: number) => { clock = now; } };
  } catch (error) { await port.close(); throw error; }
}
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
