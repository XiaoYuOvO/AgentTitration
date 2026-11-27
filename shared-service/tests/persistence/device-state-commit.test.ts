import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { Type } from "@sinclair/typebox";
import { SimulationDeviceEntitySchema } from "../../../contracts/src/simulation-device.js";
import type { ResourcePhysicalState } from "../../../contracts/src/simulation-device.js";
import { CapabilityUnit, CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ProbeRunState, ReferenceKind, ResultPresence, StopState, TerminalCode } from "../../../contracts/src/device-results.js";
import { Board, DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { DeviceStateObservationSchema, ConfirmedIdleHaltSchema, DeviceStateDraftSchema, DeviceStateOperation } from "../../../contracts/src/device-state-commit.js";
import type { DeviceStateObservation } from "../../../contracts/src/device-state-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import type { FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { deviceObservationProjection, prepareDeviceStateOperation } from "../../src/application/device/prepare-device-state-operation.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { recoveryCommitFixture } from "../fixtures/recovery-commit.js";

const instance = fixtureId(900), generation = fixtureId(901), segment = fixtureId(902), device_id = fixtureId(204);
const system: DeviceStateObservation = { kind: ObservationKind.SystemState, state: {
  state_version: 2, mode: MotionMode.Idle, armed: true, comm_state: CommunicationState.Synced,
  last_received_id: 1, active_id: 0, active_operation: ResultPresence.None, active_count: 0, last_terminal_id: 1,
  active_control_id: 0, active_control_operation: ResultPresence.None, heartbeat_remaining_ms: 1000, fault_code: "NONE" } };
const uv: DeviceStateObservation = { kind: ObservationKind.ResourceState, resource: DeviceResource.Uv, state: {
  state_version: 2, resource_version: 2, ref_kind: ReferenceKind.Manual, estimated_steps: 12, board_steps: 12,
  board_source: CounterSource.Command, output_us: null, busy: false, age_ms: 0, fault_code: "NONE" } };
const caps: Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> = { kind: ObservationKind.Terminal,
  result: { operation: NativeOperation.Capabilities, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Software,
    payload: { page: 6, next_page: 7, resource: DeviceResource.Uv, unit: CapabilityUnit.Step, can_move: true, can_home: false, can_abort: false,
      can_halt: false, can_report_executed_steps: true, ref_required: true, min_position: -1000000000, max_position: 1000000000,
      max_delta: 1000000, min_speed: 1, max_speed: 10000, verified: true } } };
const valveCaps = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, page: 9, next_page: 10, resource: DeviceResource.Valve,
  unit: CapabilityUnit.Us, can_report_executed_steps: false, ref_required: false, min_position: 500, max_position: 2500,
  max_delta: null, min_speed: null, max_speed: null } } } as const;
const valve: Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> = { kind: ObservationKind.Terminal,
  result: { operation: NativeOperation.Valve, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Output,
    payload: { valve_version: 3, applied_us: 1500, settle_elapsed_ms: 500 } } };
const valveCommand: NativeCommandDescription = { operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 500, valve_version: 1 } };
const idleStop: Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> = { kind: ObservationKind.Terminal, result: {
  operation: NativeOperation.Halt, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Board,
  payload: { target_id: 0, state_version: 4, mode: MotionMode.Hold, b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed,
    target_operation: ResultPresence.None, target_phase: ResultPresence.None, target_result_code: ResultPresence.None, target_data: null } } };
async function setup(initialDevice?: ReturnType<typeof createActionContext>["device"], recover = true) {
  const base = createActionContext(), files = new MemoryJournalFiles();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: createSimulationJournalCodec(), service_instance_id: instance,
    segment_id: segment, storage_epoch: 1, initial_offset: 0, last_durable_boundary: null, enable_simulation_commits: true });
  expect((await writer.commit({ event_type: JournalEventType.SimulationInitialized, commit_id: fixtureId(903), correlation: { operation_id: fixtureId(904) },
    input_event_ids: [], settlement_keys: [], payload: { operation: SimulationOperation.Initialize, mock: true,
      initialization_evidence_id: fixtureId(205), snapshot: base.task.value.snapshot }, changes: [
      { entity_kind: EntityKind.Device, entity_id: device_id, expected_version: 0, replacement: { ...(initialDevice ?? base.device), version: 1 } },
      ...base.inventories.map(inventory => ({ entity_kind: EntityKind.Inventory as const, entity_id: inventory.entity_id, expected_version: 0,
        replacement: { ...inventory, version: 1 } })),
    ] })).status).toBe(WriteStatus.Durable);
  if (recover) {
    const previous = writer.status().last_durable_boundary!;
    const recovered = recoveryCommitFixture({ device: base.device, tasks: [], inventories: base.inventories, recovery_event_id: fixtureId(905), now_ms: 1000 },
      previous, fixtureId(906), fixtureId(907));
    expect((await writer.commit(recovered.draft)).status).toBe(WriteStatus.Durable);
  }
  return { writer, files, base };
}
async function query(env: Awaited<ReturnType<typeof setup>>, observation: DeviceStateObservation, id: number,
  registered = true, origin_instance = instance, requested_page?: number, requested_version?: number, requested_command?: NativeCommandDescription, query_generation = generation, operation = DeviceStateOperation.Observe) {
  const operation_id = fixtureId(1000 + id), correlation = { operation_id, communication_generation: query_generation, pico_request_id: id };
  const resource = observation.kind === ObservationKind.ResourceState ? observation.resource : DeviceResource.System;
  const identity = { operation_id, originating_service_instance_id: origin_instance, originating_communication_generation: query_generation,
    observed_communication_generation: query_generation, pico_request_id: id, observed_at: "2026-01-01T00:00:00.000Z" };
  const result = observation.kind === ObservationKind.Terminal ? observation.result : null;
  const command: NativeCommandDescription = requested_command ?? (result === null ? { operation: NativeOperation.State, params: { resource } }
    : result.operation === NativeOperation.Capabilities ? { operation: NativeOperation.Capabilities, params: { page: requested_page ?? result.payload.page } }
    : { operation: NativeOperation.Halt, params: { target_id: 0, state_version: requested_version ?? 2 } });
  const intent: FactDraft = { event_type: JournalEventType.SendIntent, correlation, payload: { operation_id, unit_id: null,
    command, communication_generation: query_generation, pico_request_id: id,
    frame: JSON.stringify(command), resources: [], member_effects: [], reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } } };
  expect((await env.writer.recordFact(intent)).status).toBe(WriteStatus.Durable);
  if (registered) expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...identity, fact_key: `${operation_id}/registered`, evidence_id: fixtureId(2000 + id) } })).status).toBe(WriteStatus.Durable);
  const fact = { ...identity, fact_key: `${operation_id}/state`, evidence_id: fixtureId(3000 + id), observation };
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload: fact });
  if (saved.status !== WriteStatus.Durable) throw new Error("State fact was not durable.");
  return prepareDeviceStateOperation(operation, { device: env.writer.readDevice(device_id)!, evidence: { event_id: saved.receipt.event_id, fact }, commit_id: fixtureId(4000 + id) });
}
function pumpStop(env: Awaited<ReturnType<typeof setup>>, id: number, registered = true, origin = instance, version = 2) {
  return query(env, idleStop, id, registered, origin, undefined, version, undefined, generation, DeviceStateOperation.ConfirmPumpStop);
}
function declaredSyringeDevice() {
  const initial = createActionContext().device;
  const metadata = { knowledge: StateCertainty.Known, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [fixtureId(205)],
    device_state_version: 1, candidate: null, unknown_reason: null } as const;
  return { ...initial, value: { ...initial.value, liquid_path: { ...initial.value.liquid_path, knowledge: StateCertainty.Known,
    syringe_contents: { ...metadata, value: { volume_nl: { numerator: "13", denominator: "1" }, source_id: fixtureId(41), batch_id: fixtureId(51) } },
    valve: { valve_version: 3, output_us: { ...metadata, value: 1500 } },
    skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: 1, evidence_ids: [fixtureId(205)],
      source_id: null, batch_id: null, action: ActionType.Water } } } } as const;
}
function syringeResult(delta: number, resource_version: number, unknown = false): Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> {
  return { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: unknown ? TerminalCode.Unknown : TerminalCode.Ok,
    reason: unknown ? "TIMEOUT" : "NONE", effect: unknown ? Effect.Unknown : delta === 0 ? Effect.None : Effect.Full,
    basis: unknown ? EvidenceBasis.Unknown : EvidenceBasis.Software,
    payload: { resource_version, requested_steps: delta, sent_steps: delta, board_delta: unknown ? null : delta } } };
}
function syringeCommand(delta_steps: number, pump_version: number, valve_version = 3) {
  return { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps, speed_raw: 500, timeout_ms: 1000, pump_version, valve_version } } as const;
}
function moveQuery(env: Awaited<ReturnType<typeof setup>>, id: number, delta: number, version: number, unknown = false, command: NativeCommandDescription = syringeCommand(delta, version)) {
  return query(env, syringeResult(delta, version + 2, unknown), id, true, instance, undefined, undefined, command);
}
const platformCommand = { operation: NativeOperation.State, params: { resource: DeviceResource.Platform } } as const;
function platformObservation(platform_version = 4, state_version = platform_version + 8) {
  return { kind: ObservationKind.Terminal, result: { operation: NativeOperation.State, result_code: TerminalCode.Ok,
    reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Software,
    payload: { state_version, platform_version, x_ref: ReferenceKind.Manual, x_est: 20,
      y_ref: ReferenceKind.Manual, y_est: 30, z_ref: ReferenceKind.Manual, z_est: 0, z_safe: true } } } as const;
}
function queryPlatform(env: Awaited<ReturnType<typeof setup>>, id: number, observation: DeviceStateObservation = platformObservation(),
  registered = true, origin = instance, command: NativeCommandDescription = platformCommand) {
  return query(env, observation, id, registered, origin, undefined, undefined, command);
}
function declaredPlatformDevice(zPosition = 12) {
  const initial = declaredSyringeDevice(), metadata = { knowledge: StateCertainty.Known, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const;
  const axis = { resource_version: 2, reference: { ...metadata, value: ReferenceKind.Manual }, position: { ...metadata, value: 12 },
    board_position: { ...metadata, value: 12 }, counter_source: CounterSource.Command, stopped: { ...metadata, value: true } } as const;
  return { ...initial, value: { ...initial.value, platform_version: 3, resources: { ...initial.value.resources, X: axis, Y: axis,
    Z: { ...axis, position: { ...metadata, value: zPosition }, board_position: { ...metadata, value: zPosition } },
    RACK: { ...axis, position: { ...metadata, value: 0 }, board_position: { ...metadata, value: 0 } } } } } as const;
}
function xyCommand(dx: number, dy: number, platform_version: number): NativeCommandDescription {
  return { operation: NativeOperation.MoveXy, params: { dx, dy, sx: 500, sy: 500, platform_version, timeout_ms: 1000 } };
}
function xyObservation(dx: number, dy: number, platform_version: number, unknown = false) {
  return { kind: ObservationKind.Terminal, result: { operation: NativeOperation.MoveXy, result_code: unknown ? TerminalCode.Unknown : TerminalCode.Ok,
    reason: unknown ? "OPERATION_TIMEOUT" : "NONE", effect: unknown ? Effect.Unknown : dx === 0 && dy === 0 ? Effect.None : Effect.Full,
    basis: unknown ? EvidenceBasis.Unknown : EvidenceBasis.Software, payload: { platform_version, dx_requested: dx, dy_requested: dy, dx_sent: dx, dy_sent: dy,
      xl_board_delta: unknown ? null : dx, xr_board_delta: unknown ? null : dx, y_board_delta: unknown ? null : dy } } } as const;
}
function zCommand(dz: number, z_version: number): NativeCommandDescription {
  return { operation: NativeOperation.MoveZ, params: { dz, z_version, speed_raw: 500, timeout_ms: 1000 } };
}
function zObservation(delta: number, resource_version: number, unknown = false) {
  return { kind: ObservationKind.Terminal, result: { operation: NativeOperation.MoveZ, result_code: unknown ? TerminalCode.Unknown : TerminalCode.Ok,
    reason: unknown ? "OPERATION_TIMEOUT" : "NONE", effect: unknown ? Effect.Unknown : delta === 0 ? Effect.None : Effect.Full,
    basis: unknown ? EvidenceBasis.Unknown : EvidenceBasis.Software,
    payload: { resource_version, requested_steps: delta, sent_steps: delta, board_delta: unknown ? null : delta } } } as const;
}
function rackCommand(delta_steps: number, rack_version: number): NativeCommandDescription {
  return { operation: NativeOperation.RackMove, params: { delta_steps, rack_version, speed_raw: 4000, timeout_ms: 1000 } };
}
function rackObservation(delta: number, resource_version: number, unknown = false) {
  const observation = zObservation(delta, resource_version, unknown);
  return { ...observation, result: { ...observation.result, operation: NativeOperation.RackMove } } as const;
}
function queryMotion(env: Awaited<ReturnType<typeof setup>>, id: number, observation: DeviceStateObservation, command: NativeCommandDescription) {
  return query(env, observation, id, true, instance, undefined, undefined, command);
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
describe("新鲜设备状态原子提交", () => {
  it("B2 五路计数只更新已映射资源的停止观察", async () => {
    const env = await setup();
    const result = { operation: NativeOperation.Probe, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.None, basis: EvidenceBasis.Board,
      payload: { state_version: 2, board: Board.B2, run_state: ProbeRunState.Idle, counter_source: CounterSource.Command,
        count0: 0, count1: 2222846, count2: 0, count3: 0, count4: 0 } } as const;
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const water = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, page: 5, next_page: 6, resource: DeviceResource.Water } } } as const;
    expect((await env.writer.commit(await query(env, water, 2))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!.value.resources;
    const draft = await query(env, { kind: ObservationKind.Terminal, result }, 3, true, instance, undefined, undefined,
      { operation: NativeOperation.Probe, params: { board: Board.B2, timeout_ms: 1500 } });
    const after = draft.changes[0].replacement.value.resources;
    expect(after.WATER.stopped).toMatchObject({ value: true, basis: PhysicalBasis.BoardReported });
    expect(after.WATER.position).toEqual(before.WATER.position);
    expect(after.SYRINGE).toEqual(before.SYRINGE);
    expect(after.UV).toEqual(before.UV);
  });
  it("MXY往返与零步保存完整计量和停止，保留Z与非空液路且排队旧意图拒绝", async () => {
    const env = await setup(declaredPlatformDevice(0), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const draft = await queryMotion(env, 2, xyObservation(100, -200, 5), xyCommand(100, -200, 3));
    const stale = await queryMotion(env, 3, xyObservation(10, 20, 5), xyCommand(10, 20, 3));
    const syncing = gate(), proceed = gate(); env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    const queued = env.writer.commit(stale); expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    expect((await queued).status).toBe(WriteStatus.Rejected); env.files.beforeSync = null;
    const moved = env.writer.readDevice(device_id)!;
    expect(draft.payload.resource).toBe(DeviceResource.Platform);
    expect(moved.value).toMatchObject({ platform_version: 5, resources: {
      X: { resource_version: null, position: { value: 112 }, board_position: { value: 112 }, stopped: { value: true, basis: "command_derived" } },
      Y: { resource_version: null, position: { value: -188 }, board_position: { value: -188 }, stopped: { value: true } } } });
    expect({ ...moved.value, device_state_version: before.value.device_state_version, platform_version: before.value.platform_version,
      resources: { ...moved.value.resources, X: before.value.resources.X, Y: before.value.resources.Y } }).toEqual(before.value);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
    expect((await env.writer.commit(await queryMotion(env, 4, xyObservation(-100, 200, 7), xyCommand(-100, 200, 5)))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await queryMotion(env, 5, xyObservation(0, 0, 9), xyCommand(0, 0, 7)))).status).toBe(WriteStatus.Durable);
    const final = env.writer.readDevice(device_id)!;
    for (const resource of [DeviceResource.X, DeviceResource.Y] as const) expect(final.value.resources[resource]).toMatchObject({ position: { value: 12 }, board_position: { value: 12 } });
    expect(final.value.liquid_path).toEqual(before.value.liquid_path); expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(final);
  });
  it.each([
    { resource: DeviceResource.Z, platform_version: null, observation: zObservation, command: zCommand },
    { resource: DeviceResource.Rack, platform_version: 3, observation: rackObservation, command: rackCommand },
  ] as const)("single_position_commit $resource", async ({ resource, platform_version, observation, command }) => {
    const env = await setup(declaredPlatformDevice(0), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await queryMotion(env, 2, observation(100, 4), command(100, 2)))).status).toBe(WriteStatus.Durable);
    const moved = env.writer.readDevice(device_id)!;
    expect(moved.value).toMatchObject({ platform_version, resources: { [resource]: { resource_version: 4, position: { value: 100 },
      board_position: { value: 100 }, stopped: { knowledge: "known", value: true, basis: "command_derived" } } } });
    expect({ ...moved.value, device_state_version: before.value.device_state_version, platform_version: before.value.platform_version,
      resources: { ...moved.value.resources, [resource]: before.value.resources[resource] } }).toEqual(before.value);
    expect((await env.writer.commit(await queryMotion(env, 3, observation(10, 6), command(10, 2)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await queryMotion(env, 4, observation(-100, 6), command(-100, 4)))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await queryMotion(env, 5, observation(0, 8), command(0, 6)))).status).toBe(WriteStatus.Durable);
    const final = env.writer.readDevice(device_id)!;
    expect(final.value.resources[resource]).toMatchObject({ position: { value: 0 }, board_position: { value: 0 }, stopped: { value: true } });
    expect(final.value.liquid_path).toEqual(before.value.liquid_path);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(final);
    const draft = await queryMotion(env, 6, observation(10, 10), command(10, 8)); env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(env.writer.readDevice(device_id)).toEqual(final);
  });
  it.each([
    { name: "MXY", result: xyObservation(100, -200, 5, true), command: xyCommand(100, -200, 3), resources: [DeviceResource.X, DeviceResource.Y] as const, version: 5 },
    { name: "MZ", result: zObservation(100, 4, true), command: zCommand(100, 2), resources: [DeviceResource.Z] as const, version: null },
    { name: "RMOVE", result: rackObservation(100, 4, true), command: rackCommand(100, 2), resources: [DeviceResource.Rack] as const, version: 3 },
  ])("$name UNKNOWN只使参与轴失效，停止确认保留未知影响及完整液路", async ({ result, command, resources, version }) => {
    const env = await setup(declaredPlatformDevice(0), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await queryMotion(env, 2, result, command))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value).toMatchObject({ platform_version: version, mode: "FAULT", armed: { value: false }, unresolved_effects: [fixtureId(1002)] });
    for (const resource of resources) {
      expect(current.value.resources[resource]).toMatchObject({ counter_source: "UNKNOWN", reference: { knowledge: "unknown", candidate: { value: "MANUAL" } },
        position: { knowledge: "unknown", candidate: { value: before.value.resources[resource].position.value }, unknown_reason: "operation_unknown" },
        board_position: { knowledge: "unknown", candidate: { value: before.value.resources[resource].board_position.value } },
        stopped: { knowledge: "unknown", candidate: { value: true } } });
    }
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    expect((await env.writer.commit(await pumpStop(env, 3))).status).toBe(WriteStatus.Durable);
    const stopped = env.writer.readDevice(device_id)!;
    expect(stopped.value.unresolved_effects).toEqual(current.value.unresolved_effects);
    expect(stopped.value.liquid_path).toEqual(before.value.liquid_path);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Rack] as const) expect(stopped.value.resources[resource]).toEqual(current.value.resources[resource]);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(stopped);
  });
  it.each([
    { name: "MXY", result: { kind: ObservationKind.Terminal, result: { ...xyObservation(100, -200, 5).result, basis: EvidenceBasis.Board } } as const,
      command: xyCommand(100, -200, 3), resources: [DeviceResource.X, DeviceResource.Y] as const },
    { name: "MZ", result: { kind: ObservationKind.Terminal, result: { ...zObservation(100, 4).result, basis: EvidenceBasis.Board } } as const,
      command: zCommand(100, 2), resources: [DeviceResource.Z] as const },
  ])("BOARD $name 成功反馈与未知候选保留并可重放", async ({ result, command, resources }) => {
    for (const missing of [false, true]) {
      const initial = declaredPlatformDevice(0), unobserved = createActionContext().device.value.resources.X.position;
      if (unobserved.knowledge !== StateCertainty.Unknown) throw new Error("Expected unknown fixture position.");
      const candidate = (value: number) => ({ ...unobserved, unknown_reason: PhysicalUnknownReason.EvidenceInvalidated,
        candidate: { value, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [fixtureId(205)], device_state_version: 1 } });
      const axis = (resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z): ResourcePhysicalState => {
        const previous = initial.value.resources[resource];
        return { ...previous, counter_source: CounterSource.Encoder,
          position: missing ? candidate(previous.position.value) : previous.position,
          board_position: missing ? candidate(previous.board_position.value) : previous.board_position };
      };
      const env = await setup({ ...initial, value: { ...initial.value, resources: { ...initial.value.resources,
        X: axis(DeviceResource.X), Y: axis(DeviceResource.Y), Z: axis(DeviceResource.Z) } } }, false);
      expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
      const before = env.writer.readDevice(device_id)!;
      expect((await env.writer.commit(await queryMotion(env, 2, result, command))).status).toBe(WriteStatus.Durable);
      const current = env.writer.readDevice(device_id)!;
      for (const resource of resources) {
        const previous = before.value.resources[resource], changed = current.value.resources[resource], delta = { X: 100, Y: -200, Z: 100 }[resource];
        if (missing) {
          expect(changed.position).toMatchObject({ knowledge: "unknown", value: null, candidate: previous.position.candidate });
          expect(changed.board_position).toMatchObject({ knowledge: "unknown", value: null, candidate: previous.board_position.candidate });
        } else {
          expect(changed.position).toMatchObject({ value: previous.position.value! + delta, basis: "command_derived" });
          expect(changed.board_position).toMatchObject({ value: previous.board_position.value! + delta, basis: "board_reported" });
        }
        expect(changed.stopped).toMatchObject({ knowledge: "known", value: true, basis: "command_derived" });
        expect(changed.reference).toEqual(previous.reference);
      }
      const replay = new SimulationJournalReplay(4);
      for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
      expect(replay.readDevice(device_id)).toEqual(current);
    }
  });
  it("运动投影拒绝错误请求量及平台版本，不完整双X或单轴成功结果不能构造", async () => {
    const env = await setup(declaredPlatformDevice(0), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await queryMotion(env, 2, xyObservation(100, -200, 5), xyCommand(100, -200, 4)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await queryMotion(env, 3, xyObservation(100, -200, 5), xyCommand(99, -200, 3)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await queryMotion(env, 4, zObservation(100, 4), zCommand(99, 2)))).status).toBe(WriteStatus.Rejected);
    const xy = xyObservation(100, -200, 5), z = zObservation(100, 4);
    await expect(queryMotion(env, 5, { ...xy, result: { ...xy.result, payload: { ...xy.result.payload, xr_board_delta: 99 } } }, xyCommand(100, -200, 3))).rejects.toThrow();
    await expect(queryMotion(env, 6, { ...xy, result: { ...xy.result, basis: EvidenceBasis.Unknown } }, xyCommand(100, -200, 3))).rejects.toThrow();
    await expect(queryMotion(env, 7, { ...z, result: { ...z.result, payload: { ...z.result.payload, sent_steps: null } } }, zCommand(100, 2))).rejects.toThrow();
    expect((await env.writer.commit(await queryMotion(env, 8, rackObservation(100, 4), rackCommand(99, 2)))).status).toBe(WriteStatus.Rejected);
    const rack = rackObservation(100, 4);
    await expect(queryMotion(env, 9, { ...rack, result: { ...rack.result, payload: { ...rack.result.payload, sent_steps: null } } }, rackCommand(100, 2))).rejects.toThrow();
    expect(env.writer.readDevice(device_id)).toEqual(before);
  });
  it.each([DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Rack] as const)("%s明细与能力只更新目标资源，未知反馈保留候选并可重放", async resource => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const state = { ...uv, resource, state: { ...uv.state, busy: true } } as const;
    expect((await env.writer.commit(await query(env, state, 2))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.resources[resource]).toMatchObject({ resource_version: 2, reference: { value: "MANUAL", basis: "board_reported" },
      position: { value: 12, basis: "command_derived" }, board_position: { value: 12, basis: "command_derived" }, stopped: { value: false } });
    expect({ ...current.value.resources, [resource]: before.value.resources[resource] }).toEqual(before.value.resources);
    const capability = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, resource } } } as const;
    expect((await env.writer.commit(await query(env, capability, 3))).status).toBe(WriteStatus.Durable);
    const capable = env.writer.readDevice(device_id)!;
    expect(capable.value.capabilities[resource]).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    expect({ ...capable.value.capabilities, [resource]: current.value.capabilities[resource] }).toEqual(current.value.capabilities);
    expect(capable.value.resources).toEqual(current.value.resources);
    expect((await env.writer.commit(await query(env, { ...state, state: { ...state.state, resource_version: 3, busy: false,
      ref_kind: ReferenceKind.Unknown, estimated_steps: null, board_steps: null, board_source: CounterSource.Unknown } }, 4))).status).toBe(WriteStatus.Durable);
    const unknown = env.writer.readDevice(device_id)!;
    expect(unknown.value.resources[resource]).toMatchObject({ resource_version: 3, reference: { knowledge: "unknown", candidate: { value: "MANUAL" } },
      position: { knowledge: "unknown", candidate: { value: 12 } }, board_position: { knowledge: "unknown", candidate: { value: 12 } },
      stopped: { knowledge: "unknown", candidate: { value: false } } });
    expect((await env.writer.commit(await query(env, { ...capability, result: { ...capability.result,
      payload: { ...capability.result.payload, verified: false } } }, 5))).status).toBe(WriteStatus.Durable);
    const final = env.writer.readDevice(device_id)!;
    expect(final.value.capabilities[resource]).toMatchObject({ knowledge: "unknown", candidate: { value: true } });
    expect(final.value.resources).toEqual(unknown.value.resources); expect(final.value.liquid_path).toEqual(before.value.liquid_path);
    expect(final.value.platform_version).toBeNull(); expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(final);
  });
  it("平台同版保留明细，变版刷盘后撤销旧明细且未知汇总保留候选", async () => {
    const env = await setup(declaredPlatformDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const initial = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const same = platformObservation(3);
    expect((await env.writer.commit(await queryPlatform(env, 2, { ...same, result: { ...same.result,
      payload: { ...same.result.payload, x_est: 12, y_est: 12, z_est: 12, z_safe: false } } }))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(before.value.resources[resource].resource_version).toBe(2);
      expect(before.value.resources[resource].board_position).toEqual(initial.value.resources[resource].board_position);
      expect(before.value.resources[resource].stopped).toEqual(initial.value.resources[resource].stopped);
    }
    const draft = await queryPlatform(env, 3), syncing = gate(), proceed = gate();
    env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise; expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const changed = env.writer.readDevice(device_id)!;
    expect(draft.payload.resource).toBe(DeviceResource.Platform);
    expect(changed.value).toMatchObject({ platform_version: 4, protocol_state_version: 12,
      resources: { X: { position: { value: 20 } }, Y: { position: { value: 30 } }, Z: { position: { value: 0 } } } });
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(changed.value.resources[resource]).toMatchObject({ resource_version: null, counter_source: "UNKNOWN",
        reference: { value: "MANUAL", basis: "board_reported", evidence_ids: draft.input_event_ids },
        position: { basis: "command_derived", evidence_ids: draft.input_event_ids },
        board_position: { knowledge: "unknown", candidate: { value: 12 }, unknown_reason: "evidence_invalidated" },
        stopped: { knowledge: "unknown", candidate: { value: true } } });
    }
    expect({ ...changed.value, device_state_version: before.value.device_state_version, protocol_state_version: before.value.protocol_state_version,
      platform_version: before.value.platform_version, resources: { ...changed.value.resources, X: before.value.resources.X,
        Y: before.value.resources.Y, Z: before.value.resources.Z } }).toEqual(before.value);
    for (const [index, resource] of ([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).entries()) {
      const steps = [20, 30, 0][index]!;
      expect((await env.writer.commit(await query(env, { ...uv, resource,
        state: { ...uv.state, state_version: 12, resource_version: 3, estimated_steps: steps, board_steps: steps } }, index + 4))).status).toBe(WriteStatus.Durable);
    }
    const details = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await queryPlatform(env, 7))).status).toBe(WriteStatus.Durable);
    const retained = env.writer.readDevice(device_id)!;
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(retained.value.resources[resource].resource_version).toBe(3);
      expect(retained.value.resources[resource].board_position).toEqual(details.value.resources[resource].board_position);
      expect(retained.value.resources[resource].stopped).toEqual(details.value.resources[resource].stopped);
    }
    const unknown = platformObservation(5), observation = { ...unknown, result: { ...unknown.result,
      payload: { ...unknown.result.payload, x_ref: ReferenceKind.Unknown, x_est: null } } };
    for (const id of [8, 9]) expect((await env.writer.commit(await queryPlatform(env, id, observation))).status).toBe(WriteStatus.Durable);
    const final = env.writer.readDevice(device_id)!;
    expect(final.value.resources.X).toMatchObject({ resource_version: null, reference: { knowledge: "unknown", candidate: { value: "MANUAL" } },
      position: { knowledge: "unknown", candidate: { value: 20 } }, board_position: { knowledge: "unknown", candidate: { value: 20 } },
      stopped: { knowledge: "unknown", candidate: { value: true } } });
    expect(final.value.resources.Z.position).toMatchObject({ knowledge: "known", value: 0 });
    expect(final.value.liquid_path).toEqual(initial.value.liquid_path); expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(final); expect(replay.readInventory(fixtureId(44))).toEqual(inventory);
  });
  it("首次建立平台版本也撤销既有三轴明细并保留候选", async () => {
    const initial = declaredPlatformDevice(), env = await setup({ ...initial, value: { ...initial.value, platform_version: null } }, false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await queryPlatform(env, 2))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.platform_version).toBe(4);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) {
      expect(current.value.resources[resource]).toMatchObject({ resource_version: null, counter_source: "UNKNOWN",
        board_position: { knowledge: "unknown", candidate: { value: 12 } }, stopped: { knowledge: "unknown", candidate: { value: true } } });
    }
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("平台查询绑定资源与身份，拒绝版本回退及错误能力页，同步失败保留原设备", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await queryPlatform(env, 2, platformObservation(), false))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await queryPlatform(env, 3, platformObservation(), true, fixtureId(999)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await queryPlatform(env, 4, platformObservation(), true, instance,
      { operation: NativeOperation.State, params: { resource: DeviceResource.Z } }))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Z }, 5, true, instance, undefined, undefined,
      { operation: NativeOperation.State, params: { resource: DeviceResource.X } }))).status).toBe(WriteStatus.Rejected);
    const capability = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, page: 0, next_page: 1, resource: DeviceResource.Platform } } } as const;
    expect((await env.writer.commit(await query(env, capability, 6, true, instance, 1))).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    expect((await env.writer.commit(await queryPlatform(env, 7))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, capability, 8))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.capabilities.PLATFORM).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    await expect(queryPlatform(env, 9, platformObservation(3, 12))).rejects.toThrow();
    await expect(queryPlatform(env, 10, platformObservation(4, 11))).rejects.toThrow();
    const draft = await queryPlatform(env, 11, platformObservation(5)); env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
    expect(env.writer.readDevice(device_id)).toEqual(current);
  });
  it("管理针筒往返撤销内容及跳过依据，零步保留液路并可重放", async () => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44)), draft = await moveQuery(env, 3, 100, 2);
    const syncing = gate(), proceed = gate(); env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const current = env.writer.readDevice(device_id)!;
    expect(draft.payload.resource).toBe(DeviceResource.Syringe);
    expect(current.value.resources.SYRINGE).toMatchObject({ resource_version: 4, position: { value: 112, basis: "command_derived" },
      board_position: { value: 112, basis: "command_derived" }, stopped: { value: true, basis: "command_derived" } });
    expect(current.value.resources.SYRINGE.reference).toEqual(before.value.resources.SYRINGE.reference);
    expect({ ...current.value.resources, SYRINGE: before.value.resources.SYRINGE }).toEqual(before.value.resources);
    expect(current.value.protocol_state_version).toBe(before.value.protocol_state_version);
    expect(current.value.liquid_path).toMatchObject({ version: before.value.liquid_path.version + 1, knowledge: "unknown", skip_basis: null,
      syringe_contents: { knowledge: "unknown", value: null, candidate: { value: declaredSyringeDevice().value.liquid_path.syringe_contents.value } },
      invalidated_by: { operation_id: draft.correlation.operation_id, event_id: draft.input_event_ids[0], reason: "external_operation" } });
    expect(before.value.liquid_path.skip_basis).not.toBeNull();
    expect(current.value.liquid_path.valve).toEqual(before.value.liquid_path.valve);
    expect(current.value.unresolved_effects).toEqual(before.value.unresolved_effects);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
    expect((await env.writer.commit(await moveQuery(env, 4, -100, 4))).status).toBe(WriteStatus.Durable);
    const returned = env.writer.readDevice(device_id)!;
    expect(returned.value.resources.SYRINGE.position).toMatchObject({ value: 12 });
    expect(returned.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "unknown", candidate: { value: { volume_nl: { numerator: "13" } } } });
    expect((await env.writer.commit(await moveQuery(env, 5, 0, 6))).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)!.value.liquid_path).toEqual(returned.value.liquid_path);
    expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
    expect(replay.readInventory(fixtureId(44))).toEqual(inventory);
  });
  it("零步保留已知非空内容与跳过依据，排队旧替换被拒绝", async () => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, zero = await moveQuery(env, 3, 0, 2), stale = await moveQuery(env, 4, 100, 2);
    const syncing = gate(), proceed = gate(); env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(zero); await syncing.promise;
    const queued = env.writer.commit(stale);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    expect((await queued).status).toBe(WriteStatus.Rejected); env.files.beforeSync = null;
    const current = env.writer.readDevice(device_id)!;
    expect(current).toEqual(zero.changes[0].replacement);
    expect(current.value.resources.SYRINGE).toMatchObject({ resource_version: 4, position: { value: 12 } });
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    expect(current.value.liquid_path.syringe_contents).toMatchObject({ knowledge: "known", value: { volume_nl: { numerator: "13" } } });
    expect(current.value.liquid_path.skip_basis).not.toBeNull();
    expect(env.writer.status().fault).toBeNull();
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("针筒UNKNOWN保留候选与未知影响，停止确认保留未知历史量", async () => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    const inventory = env.writer.readInventory(fixtureId(44)), draft = await moveQuery(env, 3, 10, 2, true);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value).toMatchObject({ mode: "FAULT", armed: { value: false }, unresolved_effects: [draft.correlation.operation_id] });
    expect(current.value.resources.SYRINGE).toMatchObject({ resource_version: 4, position: { knowledge: "unknown", candidate: { value: 12 }, unknown_reason: "operation_unknown" },
      reference: { knowledge: "unknown", candidate: { value: "MANUAL" } }, board_position: { knowledge: "unknown", candidate: { value: 12 } }, stopped: { knowledge: "unknown" } });
    expect(current.value.liquid_path).toMatchObject({ knowledge: "unknown", skip_basis: null, syringe_contents: { knowledge: "unknown", unknown_reason: "operation_unknown",
      candidate: { value: { volume_nl: { numerator: "13" } } } }, invalidated_by: { reason: "operation_unknown" } });
    if (idleStop.result.operation !== NativeOperation.Halt) throw new Error("Expected HALT fixture.");
    const stop = { ...idleStop, result: { ...idleStop.result, payload: { ...idleStop.result.payload, mode: MotionMode.Fault } } } as const;
    expect((await env.writer.commit(await query(env, stop, 4, true, instance, undefined, 2, undefined, generation, DeviceStateOperation.ConfirmPumpStop))).status).toBe(WriteStatus.Durable);
    const stopped = env.writer.readDevice(device_id)!;
    expect(stopped.value.resources.SYRINGE.stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported" });
    expect(stopped.value.unresolved_effects).toEqual(current.value.unresolved_effects);
    expect(stopped.value.liquid_path).toEqual(current.value.liquid_path);
    expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(stopped);
  });
  it("针筒成功计量和UNKNOWN结果头必须匹配", async () => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    const valid = syringeResult(100, 4);
    if (valid.result.operation !== NativeOperation.PumpMove) throw new Error("Expected pump fixture.");
    const result = valid.result;
    await expect(query(env, { ...valid, result: { ...result, payload: { ...result.payload, sent_steps: null } } }, 3,
      true, instance, undefined, undefined, syringeCommand(100, 2))).rejects.toThrow();
    await expect(query(env, { ...valid, result: { ...result, result_code: TerminalCode.Unknown } }, 4,
      true, instance, undefined, undefined, syringeCommand(100, 2))).rejects.toThrow();
    expect(env.writer.readDevice(device_id)!.value.liquid_path).toEqual(declaredSyringeDevice().value.liquid_path);
  });
  it("针筒提交拒绝旧依赖和其他泵，同步失败保持原设备", async () => {
    const env = await setup(declaredSyringeDevice(), false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    const commands: readonly NativeCommandDescription[] = [syringeCommand(100, 1), syringeCommand(100, 2, 1),
      { operation: NativeOperation.PumpMove, params: { ...syringeCommand(100, 2).params, pump: DeviceResource.Water } }];
    for (const [index, command] of commands.entries()) {
      expect((await env.writer.commit(await moveQuery(env, 3 + index, 100, 2, false, command))).status).toBe(WriteStatus.Rejected);
    }
    const draft = await moveQuery(env, 6, 100, 2); env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
    expect(env.writer.readDevice(device_id)).toEqual(before);
  });
  it("固定旧版UV状态、能力和HALT日志按原替换值完整重放", async () => {
    const input: unknown = JSON.parse(await readFile(new URL("../fixtures/uv-state-909b013.json", import.meta.url), "utf8"));
    const checked = createValidator(Type.Object({ source_commit: Type.String({ pattern: "^[0-9a-f]{7,40}$" }), journal: Type.String({ minLength: 1 }),
      device: SimulationDeviceEntitySchema }, { additionalProperties: false }))(input);
    if (!checked.valid) throw new Error("Invalid fixed UV journal fixture.");
    expect(checked.value.source_commit).toBe("909b013");
    const replay = new SimulationJournalReplay(4);
    for (const line of checked.value.journal.trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(checked.value.device.entity_id)).toEqual(checked.value.device);
  });
  it("恢复后按事实发布SYSTEM与UV，刷盘前不可见，整链重放保留相同状态", async () => {
    const env = await setup(), before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const draft = await query(env, system, 1), syncing = gate(), proceed = gate();
    env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    expect(env.writer.readDevice(device_id)?.value).toMatchObject({ communication_generation: generation, protocol_state_version: 2,
      armed: { knowledge: "known", value: true, basis: "board_reported", evidence_ids: draft.input_event_ids } });
    const resource = await query(env, uv, 2);
    expect((await env.writer.commit(resource)).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.resources.UV).toMatchObject({ reference: { value: "MANUAL", basis: "board_reported" },
      position: { value: 12, basis: "command_derived" }, board_position: { value: 12, basis: "command_derived" }, stopped: { knowledge: "unknown" } });
    expect(current.value.capabilities).toEqual(before.value.capabilities);
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const missing = await query(env, { ...uv, state: { ...uv.state, ref_kind: ReferenceKind.Unknown, estimated_steps: null,
      board_source: CounterSource.Unknown, busy: true } }, 3);
    expect((await env.writer.commit(missing)).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)?.value.resources.UV).toMatchObject({ position: { knowledge: "unknown", candidate: { value: 12 } },
      board_position: { knowledge: "unknown", candidate: { value: 12 } }, stopped: { knowledge: "known", value: false } });
    const length = env.files.bytes.length;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes.length).toBe(length);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
    expect(replay.readInventory(fixtureId(44))).toEqual(inventory);
  });
  it("拒绝夹带物理值、旧实例事实和缺少登记的查询", async () => {
    const env = await setup(), before = env.writer.readDevice(device_id), draft = await query(env, system, 1);
    const altered = structuredClone(draft); Reflect.set(altered.changes[0].replacement.value.armed, "value", false);
    expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, system, 2, true, fixtureId(999)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, system, 3, false))).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    expect(env.writer.status().fault).toBeNull();
  });
  it("双泵能力只更新本项，未验证时保留候选并完整重放", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, observation = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload,
      page: 11, next_page: -1, resource: DeviceResource.ParSyringeWater, unit: CapabilityUnit.None,
      min_position: null, max_position: null, max_delta: null, min_speed: null, max_speed: null } } } as const;
    const draft = await query(env, observation, 2); expect(draft.payload.resource).toBe(DeviceResource.ParSyringeWater);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); const current = env.writer.readDevice(device_id)!;
    expect(current.value.capabilities.PAR_SYRINGE_WATER).toMatchObject({ knowledge: StateCertainty.Known, value: true, evidence_ids: draft.input_event_ids });
    expect({ ...current.value, device_state_version: before.value.device_state_version, capabilities: before.value.capabilities }).toEqual(before.value);
    const altered = structuredClone(await query(env, observation, 3)); Reflect.set(altered.changes[0].replacement.value.capabilities, "WATER", current.value.capabilities.PAR_SYRINGE_WATER);
    expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, observation, 4, true, instance, 10))).status).toBe(WriteStatus.Rejected);
    const unknown = { ...observation, result: { ...observation.result, payload: { ...observation.result.payload, verified: false } } };
    expect((await env.writer.commit(await query(env, unknown, 5))).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)!.value.capabilities.PAR_SYRINGE_WATER).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: true } });
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
  });
  it("双泵能力拒绝位移单位及非空数值范围", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const observation = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, page: 11, next_page: -1,
      resource: DeviceResource.ParSyringeWater, unit: CapabilityUnit.None, min_position: null, max_position: null, max_delta: null, min_speed: null, max_speed: null } } } as const;
    for (const [index, fields] of [{ unit: CapabilityUnit.Step }, { max_delta: 1 }, { verified: false, min_speed: 1 }].entries())
      await expect(query(env, { ...observation, result: { ...observation.result, payload: { ...observation.result.payload, ...fields } } }, index + 2)).rejects.toThrow();
  });
  it("阀能力同步后才可见，未验证结果保留候选且完整重放相同", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventories = env.base.inventories.map(entry => env.writer.readInventory(entry.entity_id));
    const draft = await query(env, valveCaps, 2), syncing = gate(), proceed = gate();
    expect(draft.payload.resource).toBe(DeviceResource.Valve); env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    try { const pending = env.writer.commit(draft); await syncing.promise; expect(env.writer.readDevice(device_id)).toEqual(before);
      proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    } finally { proceed.release(); env.files.beforeSync = null; }
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.capabilities.VALVE).toMatchObject({ knowledge: StateCertainty.Known, value: true, basis: PhysicalBasis.BoardReported, evidence_ids: draft.input_event_ids });
    expect(current.version).toBe(before.version + 1);
    expect({ ...current.value, device_state_version: before.value.device_state_version, capabilities: before.value.capabilities }).toEqual(before.value);
    expect({ ...current.value.capabilities, VALVE: before.value.capabilities.VALVE }).toEqual(before.value.capabilities);
    const length = env.files.bytes.length; expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes.length).toBe(length);
    const unsupported = { ...valveCaps, result: { ...valveCaps.result, payload: { ...valveCaps.result.payload, verified: false } } };
    expect((await env.writer.commit(await query(env, unsupported, 3))).status).toBe(WriteStatus.Durable);
    const candidate = env.writer.readDevice(device_id)!.value.capabilities.VALVE;
    expect(candidate).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: true, basis: PhysicalBasis.BoardReported, evidence_ids: draft.input_event_ids } });
    expect((await env.writer.commit(await query(env, unsupported, 4))).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)!.value.capabilities.VALVE.candidate).toEqual(candidate.candidate);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
    expect(env.base.inventories.map(entry => replay.readInventory(entry.entity_id))).toEqual(inventories);
  });
  it("阀能力拒绝错误页、缺少登记、旧实例和夹带其他能力", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await query(env, valveCaps, 2, true, instance, 8))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, valveCaps, 3, false))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, valveCaps, 4, true, fixtureId(999)))).status).toBe(WriteStatus.Rejected);
    const draft = await query(env, valveCaps, 5), copy = structuredClone(draft); Reflect.set(copy.changes[0].replacement.value.capabilities, "UV", copy.changes[0].replacement.value.capabilities.VALVE);
    expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expect(env.writer.readDevice(device_id)).toEqual(before);
    await expect(query(env, valveCaps, 6, true, instance, undefined, undefined, undefined, fixtureId(999))).rejects.toThrow();
  });
  it("阀能力拒绝步数单位、无效输出范围及步数速度字段", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id), invalid = [{ unit: CapabilityUnit.Step }, { min_position: -1 }, { min_position: 2600 },
      { min_position: null }, { max_delta: 1 }, { min_speed: 1 }, { next_page: 9 },
      { verified: false, max_delta: 1 }, { verified: false, min_speed: 1 }, { verified: false, max_speed: 1 }];
    for (const [index, fields] of invalid.entries()) await expect(query(env, { ...valveCaps, result: { ...valveCaps.result,
      payload: { ...valveCaps.result.payload, ...fields } } }, index + 2)).rejects.toThrow();
    expect(env.writer.readDevice(device_id)).toEqual(before); expect(env.writer.status().fault).toBeNull();
  });
  it("阀能力同步失败保留原依据并冻结写入", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const draft = await query(env, valveCaps, 2), before = env.writer.readDevice(device_id); env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(env.writer.readDevice(device_id)).toEqual(before);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
  });
  it("UV能力来自已登记的CAPS页，未验证结果使旧能力退为候选并可重放", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, input = await query(env, caps, 2);
    expect((await env.writer.commit(input)).status).toBe(WriteStatus.Durable);
    const supported = env.writer.readDevice(device_id)!;
    expect(supported.value.capabilities.UV).toMatchObject({ knowledge: "known", value: true, basis: "board_reported", evidence_ids: input.input_event_ids });
    expect(supported.value.resources).toEqual(before.value.resources); expect(supported.value.liquid_path).toEqual(before.value.liquid_path);
    expect((await env.writer.commit(await query(env, caps, 3, true, instance, 5))).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readDevice(device_id)).toEqual(supported);
    const unsupported = { ...caps, result: { ...caps.result, payload: { ...caps.result.payload, verified: false } } };
    expect((await env.writer.commit(await query(env, unsupported, 4))).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)?.value.capabilities.UV).toMatchObject({ knowledge: "unknown", candidate: { value: true } });
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
  });
  it.each([
    [DeviceResource.Syringe, 4, CounterSource.Encoder, PhysicalBasis.BoardReported, 0, 200000, 200000],
    [DeviceResource.Water, 5, CounterSource.Command, PhysicalBasis.CommandDerived, -1000000000, 1000000000, 1000000],
  ] as const)("%s状态与能力只更新本泵，拒绝失配且整链重放相同", async (resource, page, board_source, board_basis, min_position, max_position, max_delta) => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const state: Extract<DeviceStateObservation, { kind: ObservationKind.ResourceState }> = { ...uv, resource, state: { ...uv.state, board_source } };
    const draft = await query(env, state, 2), syncing = gate(), proceed = gate();
    expect(draft.payload.resource).toBe(resource);
    env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const positioned = env.writer.readDevice(device_id)!;
    expect(positioned.value.resources[resource]).toMatchObject({ resource_version: 2, reference: { value: "MANUAL", basis: "board_reported" },
      position: { value: 12, basis: "command_derived" }, board_position: { value: 12, basis: board_basis }, stopped: { knowledge: "unknown" } });
    expect({ ...positioned.value.resources, [resource]: before.value.resources[resource] }).toEqual(before.value.resources);
    expect(positioned.value.liquid_path).toEqual(before.value.liquid_path);
    const capability: Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> = { ...caps,
      result: { ...caps.result, payload: { ...caps.result.payload, resource, page, next_page: page + 1, min_position, max_position, max_delta } } };
    const supported = await query(env, capability, 3);
    expect(supported.payload.resource).toBe(resource); expect((await env.writer.commit(supported)).status).toBe(WriteStatus.Durable);
    const capable = env.writer.readDevice(device_id)!;
    expect(capable.value.capabilities[resource]).toMatchObject({ knowledge: "known", value: true, basis: "board_reported", evidence_ids: supported.input_event_ids });
    expect({ ...capable.value.capabilities, [resource]: before.value.capabilities[resource] }).toEqual(before.value.capabilities);
    expect(capable.value.resources).toEqual(positioned.value.resources);
    const unsupported = { ...capability, result: { ...capability.result, payload: { ...capability.result.payload, verified: false } } };
    expect((await env.writer.commit(await query(env, unsupported, 4))).status).toBe(WriteStatus.Durable);
    expect(env.writer.readDevice(device_id)!.value.capabilities[resource]).toMatchObject({ knowledge: "unknown", candidate: { value: true } });
    const missing = { ...state, state: { ...state.state, resource_version: 3, ref_kind: ReferenceKind.Unknown, estimated_steps: null,
      board_steps: null, board_source: CounterSource.Unknown, busy: true } };
    expect((await env.writer.commit(await query(env, missing, 5))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.resources[resource]).toMatchObject({ position: { knowledge: "unknown", candidate: { value: 12 } },
      board_position: { knowledge: "unknown", candidate: { value: 12 } }, stopped: { knowledge: "known", value: false } });
    const mismatch = await query(env, { ...state, state: { ...state.state, resource_version: 4 } }, 6, true, instance, undefined, undefined,
      { operation: NativeOperation.State, params: { resource: DeviceResource.Uv } });
    expect((await env.writer.commit(mismatch)).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, capability, 7, true, instance, page + 1))).status).toBe(WriteStatus.Rejected);
    expect(env.writer.readDevice(device_id)).toEqual(current); expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    expect(current.value.liquid_path).toEqual(before.value.liquid_path);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("无活动停止刷盘后发布UV停止依据，拒绝未确认及意图版本不符并可重放", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const halt = idleStop;
    expect(createValidator(DeviceStateObservationSchema)({ ...halt, result: { ...halt.result,
      payload: { ...halt.result.payload, b2_stop_state: StopState.Sent } } }).valid).toBe(false);
    const wrongVersion = await query(env, halt, 2, true, instance, undefined, 4);
    expect((await env.writer.commit(wrongVersion)).status).toBe(WriteStatus.Rejected);
    const missingRegistration = await query(env, halt, 3, false);
    expect((await env.writer.commit(missingRegistration)).status).toBe(WriteStatus.Rejected);
    const draft = await query(env, halt, 4), syncing = gate(), proceed = gate();
    env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const current = env.writer.readDevice(device_id)!;
    expect(current.value).toMatchObject({ protocol_state_version: 4, mode: "HOLD", armed: { value: false, basis: "board_reported" },
      resources: { UV: { stopped: { knowledge: "known", value: true, basis: "board_reported", evidence_ids: draft.input_event_ids } } } });
    expect({ ...current.value, device_state_version: before.value.device_state_version, protocol_state_version: before.value.protocol_state_version,
      mode: before.value.mode, armed: before.value.armed, resources: { ...current.value.resources,
        UV: { ...current.value.resources.UV, stopped: before.value.resources.UV.stopped } } }).toEqual(before.value);
    expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("三泵停止按单次刷盘发布，保留非空内容及位置并可重放", async () => {
    const initial = createActionContext().device, output = initial.value.liquid_path.valve.output_us;
    if (output.knowledge !== StateCertainty.Unknown) throw new Error("Expected unknown fixture output.");
    const contents = { knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "13", denominator: "1" }, source_id: fixtureId(41), batch_id: fixtureId(51) },
      basis: PhysicalBasis.OperatorDeclared, evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const;
    const env = await setup({ ...initial, value: { ...initial.value, liquid_path: { ...initial.value.liquid_path, knowledge: StateCertainty.Unknown,
      syringe_contents: contents, valve: { ...initial.value.liquid_path.valve, output_us: output } } } }, false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Syringe }, 2))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, { ...uv, resource: DeviceResource.Water }, 3))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const draft = await pumpStop(env, 4), altered = structuredClone(draft);
    Reflect.set(altered.changes[0].replacement.value.resources.SYRINGE.position, "value", 999);
    expect((await env.writer.commit(altered)).status).toBe(WriteStatus.Rejected);
    expect(createValidator(DeviceStateDraftSchema)({ ...draft, payload: { ...draft.payload, resource: DeviceResource.Uv } }).valid).toBe(false);
    const syncing = gate(), proceed = gate(); env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const current = env.writer.readDevice(device_id)!;
    expect(draft.payload).toMatchObject({ operation: "confirm_pump_stop", resource: "SYSTEM" });
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv] as const) {
      expect(current.value.resources[resource].stopped).toMatchObject({ knowledge: "known", value: true, basis: "board_reported",
        device_state_version: before.value.device_state_version + 1, evidence_ids: draft.input_event_ids });
      expect({ ...current.value.resources[resource], stopped: before.value.resources[resource].stopped }).toEqual(before.value.resources[resource]);
    }
    expect(current.version).toBe(before.version + 1); expect(current.value.armed).toMatchObject({ value: false, basis: "board_reported" });
    expect(current.value.liquid_path).toEqual(before.value.liquid_path); expect(current.value.liquid_path.syringe_contents).toEqual(contents);
    expect(current.value.capabilities).toEqual(before.value.capabilities); expect(current.value.unresolved_effects).toEqual(before.value.unresolved_effects);
    expect(current.value.resources.X).toEqual(before.value.resources.X); expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    const length = env.files.bytes.length;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes.length).toBe(length);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("三泵停止拒绝错误身份和请求版本，同步失败保持原设备", async () => {
    const env = await setup(); expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!;
    expect((await env.writer.commit(await pumpStop(env, 2, false))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await pumpStop(env, 3, true, fixtureId(999)))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await pumpStop(env, 4, true, instance, 4))).status).toBe(WriteStatus.Rejected);
    const draft = await pumpStop(env, 5); env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(env.writer.readDevice(device_id)).toEqual(before);
  });
  it("三泵停止输入限定两板确认的成功无活动终态", () => {
    const input = { device: createActionContext().device, commit_id: fixtureId(5000), evidence: { event_id: fixtureId(5001), fact: {
      operation_id: fixtureId(5002), originating_service_instance_id: instance, originating_communication_generation: generation,
      observed_communication_generation: generation, pico_request_id: 1, observed_at: "2026-01-01T00:00:00.000Z", evidence_id: fixtureId(5003),
      fact_key: "pump-stop", observation: idleStop } } };
    const validate = createValidator(ConfirmedIdleHaltSchema);
    expect(validate(input.evidence.fact.observation).valid).toBe(true);
    for (const result of [{ ...idleStop.result, result_code: TerminalCode.Failed }, { ...idleStop.result, effect: Effect.None },
      { ...idleStop.result, basis: EvidenceBasis.Software }, { ...idleStop.result, payload: { ...idleStop.result.payload, b1_stop_state: StopState.Sent } },
      { ...idleStop.result, payload: { ...idleStop.result.payload, b2_stop_state: StopState.Sent } }]) {
      expect(validate({ ...idleStop, result }).valid).toBe(false);
    }
    expect(() => prepareDeviceStateOperation(DeviceStateOperation.ConfirmPumpStop, { ...input,
      evidence: { ...input.evidence, fact: { ...input.evidence.fact, observation: system } } })).toThrow();
  });
  it("资源版本变化时旧停止值只作候选，未变化时保留原依据", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(await query(env, uv, 2))).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!;
    const stopped = { ...current.value.armed, device_state_version: current.value.device_state_version };
    const device = { ...current, value: { ...current.value, resources: { ...current.value.resources, UV: { ...current.value.resources.UV, stopped } } } };
    const evidence = { event_id: fixtureId(5000), fact: { operation_id: fixtureId(5001), originating_service_instance_id: instance,
      originating_communication_generation: generation, observed_communication_generation: generation, pico_request_id: 3,
      observed_at: "2026-01-01T00:00:00.000Z", evidence_id: fixtureId(5002), fact_key: "stop-version", observation: uv } };
    const same = prepareDeviceStateCommit({ device, evidence, commit_id: fixtureId(5003) });
    expect(same.changes[0].replacement.value.resources.UV.stopped).toEqual(stopped);
    const changed = prepareDeviceStateCommit({ device, evidence: { ...evidence, fact: { ...evidence.fact,
      observation: { ...uv, state: { ...uv.state, resource_version: 3 } } } }, commit_id: fixtureId(5004) });
    expect(changed.changes[0].replacement.value.resources.UV.stopped).toMatchObject({ knowledge: "unknown", candidate: { value: true } });
  });
  it("阀输出刷盘后发布，针筒内容保持未知，旧阀事实拒绝且整链可重放", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const draft = await query(env, valve, 2, true, instance, undefined, undefined, valveCommand), syncing = gate(), proceed = gate();
    expect(draft.payload.resource).toBe(DeviceResource.Valve);
    env.files.beforeSync = async () => { syncing.release(); await proceed.promise; };
    const pending = env.writer.commit(draft); await syncing.promise;
    expect(env.writer.readDevice(device_id)).toEqual(before);
    proceed.release(); expect((await pending).status).toBe(WriteStatus.Durable); env.files.beforeSync = null;
    const current = env.writer.readDevice(device_id)!;
    expect(current.value.liquid_path).toMatchObject({ version: before.value.liquid_path.version + 1, knowledge: "unknown",
      valve: { valve_version: 3, output_us: { knowledge: "known", value: 1500, basis: "command_derived", evidence_ids: draft.input_event_ids } },
      skip_basis: null, invalidated_by: { operation_id: draft.correlation.operation_id, event_id: draft.input_event_ids[0], reason: "external_operation" } });
    expect(current.value.liquid_path.syringe_contents).toEqual(before.value.liquid_path.syringe_contents);
    expect({ ...current.value, device_state_version: before.value.device_state_version, liquid_path: before.value.liquid_path }).toEqual(before.value);
    expect(env.writer.readInventory(fixtureId(44))).toEqual(inventory);
    await expect(query(env, valve, 3, true, instance, undefined, undefined, valveCommand)).rejects.toThrow();
    expect(env.writer.readDevice(device_id)).toEqual(current);
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("阀输出提交与重放保留已知非空内容，管理切换撤销旧跳过依据", async () => {
    const before = createActionContext().device, output = before.value.liquid_path.valve.output_us;
    if (output.knowledge !== StateCertainty.Unknown) throw new Error("Expected unknown fixture output.");
    const contents = { knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "13", denominator: "1" }, source_id: fixtureId(41), batch_id: fixtureId(51) },
      basis: PhysicalBasis.OperatorDeclared, evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const;
    const device = { ...before, value: { ...before.value,
      liquid_path: { ...before.value.liquid_path, knowledge: StateCertainty.Unknown, syringe_contents: contents,
        valve: { valve_version: null, output_us: output },
        skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: 1, evidence_ids: [fixtureId(205)],
          source_id: null, batch_id: null, action: ActionType.Water } } } } as const;
    const env = await setup(device, false);
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const prior = env.writer.readDevice(device_id)!, draft = await query(env, valve, 2, true, instance, undefined, undefined, valveCommand);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
    const current = env.writer.readDevice(device_id)!, liquid = current.value.liquid_path;
    expect(liquid.knowledge).toBe(StateCertainty.Known); expect(liquid.syringe_contents).toEqual(contents);
    expect(liquid.valve.output_us).toMatchObject({ value: 1500, basis: PhysicalBasis.CommandDerived, evidence_ids: draft.input_event_ids });
    expect(liquid.last_source).toEqual(prior.value.liquid_path.last_source);
    expect(liquid.last_completed_action).toEqual(prior.value.liquid_path.last_completed_action);
    expect(liquid.skip_basis).toBeNull(); expect(prior.value.liquid_path.skip_basis).not.toBeNull();
    const replay = new SimulationJournalReplay(4);
    for (const line of env.files.bytes.toString("utf8").trim().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readDevice(device_id)).toEqual(current);
  });
  it("阀投影拒绝意图输出、等待时长、版本失配及缺少登记或旧实例", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id);
    const commands: NativeCommandDescription[] = [
      { operation: NativeOperation.Valve, params: { pulse_width_us: 1501, settle_ms: 500, valve_version: 1 } },
      { operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 501, valve_version: 1 } },
      { operation: NativeOperation.Valve, params: { pulse_width_us: 1500, settle_ms: 500, valve_version: 3 } }];
    for (const [index, command] of commands.entries()) {
      expect((await env.writer.commit(await query(env, valve, index + 2, true, instance, undefined, undefined, command))).status).toBe(WriteStatus.Rejected);
    }
    expect((await env.writer.commit(await query(env, valve, 5, false, instance, undefined, undefined, valveCommand))).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.commit(await query(env, valve, 6, true, fixtureId(999), undefined, undefined, valveCommand))).status).toBe(WriteStatus.Rejected);
    expect(createValidator(DeviceStateObservationSchema)({ ...valve, result: { ...valve.result, payload: { ...valve.result.payload, applied_us: null } } }).valid).toBe(false);
    const late = await query(env, valve, 7, false, instance, undefined, undefined, valveCommand);
    expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation: late.correlation, payload: {
      operation_id: late.correlation.operation_id, originating_service_instance_id: instance, originating_communication_generation: generation,
      observed_communication_generation: generation, pico_request_id: 7, observed_at: "2026-01-01T00:00:00.000Z",
      fact_key: "late-valve-registration", evidence_id: fixtureId(5300) } })).status).toBe(WriteStatus.Durable);
    expect((await env.writer.commit(late)).status).toBe(WriteStatus.Rejected);
    await expect(query(env, valve, 8, true, instance, undefined, undefined, valveCommand, fixtureId(999))).rejects.toThrow();
    const validate = createValidator(DeviceStateObservationSchema);
    for (const result of [
      { ...valve.result, result_code: TerminalCode.Failed }, { ...valve.result, effect: Effect.Partial },
      { ...valve.result, basis: EvidenceBasis.Software }]) {
      expect(validate({ kind: ObservationKind.Terminal, result }).valid).toBe(false);
    }
    expect(env.writer.readDevice(device_id)).toEqual(before);
  });
  it("阀状态提交同步失败保留原液路并冻结后续提交", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const draft = await query(env, valve, 2, true, instance, undefined, undefined, valveCommand), before = env.writer.readDevice(device_id);
    env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
  });
  it("状态同步失败保留恢复值并冻结后续写入", async () => {
    const env = await setup(), draft = await query(env, system, 1), before = env.writer.readDevice(device_id);
    env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
  });
});

it("中断核对连接只投影停稳系统读回，保留原液路和未决影响", async () => {
  const env = await setup();
  const stopped = { ...system, state: { ...system.state, armed: false, mode: MotionMode.Unarmed } } as const;
  const draft = await query(env, stopped, 8);
  const device = env.writer.readDevice(device_id)!;
  const operation_id = fixtureId(1008);
  const evidence = { event_id: draft.input_event_ids[0], fact: { operation_id,
    originating_service_instance_id: instance, originating_communication_generation: generation, observed_communication_generation: generation,
    pico_request_id: 8, observed_at: "2026-01-01T00:00:00.000Z", observation: stopped, evidence_id: fixtureId(3008), fact_key: operation_id + "/state" } };
  const input = { device: { ...device, value: { ...device.value, mock: false as const, device_mode: DeviceMode.PicoField as const, hardware_verified: true as const, snapshot_hash: "0".repeat(64), unresolved_effects: [fixtureId(8557)] } },
    evidence, commit_id: fixtureId(4008) };
  const { changes } = deviceObservationProjection(DeviceStateOperation.ReconciliationConnect, input);
  expect(changes.communication_generation).toBe(generation);
  expect(changes).not.toHaveProperty("liquid_path");
  expect(changes).not.toHaveProperty("unresolved_effects");
  expect(() => deviceObservationProjection(DeviceStateOperation.ReconciliationConnect,
    { ...input, evidence: { ...evidence, fact: { ...evidence.fact, observation: system } } })).toThrow();
});
