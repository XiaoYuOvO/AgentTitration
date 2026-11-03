import { describe, expect, it } from "vitest";
import { CapabilityUnit, CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, ResultPresence, StopState, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { DeviceStateObservationSchema } from "../../../contracts/src/device-state-commit.js";
import type { DeviceStateObservation } from "../../../contracts/src/device-state-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import type { FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { prepareDeviceStateCommit } from "../../src/application/device/prepare-device-state.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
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
async function setup() {
  const base = createActionContext(), files = new MemoryJournalFiles();
  const writer = new JournalWriter({ files, handle: files.handle, codec: createSimulationJournalCodec(), service_instance_id: instance,
    segment_id: segment, storage_epoch: 1, initial_offset: 0, last_durable_boundary: null, enable_simulation_commits: true });
  expect((await writer.commit({ event_type: JournalEventType.SimulationInitialized, commit_id: fixtureId(903), correlation: { operation_id: fixtureId(904) },
    input_event_ids: [], settlement_keys: [], payload: { operation: SimulationOperation.Initialize, mock: true,
      initialization_evidence_id: fixtureId(205), snapshot: base.task.value.snapshot }, changes: [
      { entity_kind: EntityKind.Device, entity_id: device_id, expected_version: 0, replacement: { ...base.device, version: 1 } },
      ...base.inventories.map(inventory => ({ entity_kind: EntityKind.Inventory as const, entity_id: inventory.entity_id, expected_version: 0,
        replacement: { ...inventory, version: 1 } })),
    ] })).status).toBe(WriteStatus.Durable);
  const previous = writer.status().last_durable_boundary!;
  const recovered = recoveryCommitFixture({ device: base.device, tasks: [], inventories: base.inventories, recovery_event_id: fixtureId(905), now_ms: 1000 },
    previous, fixtureId(906), fixtureId(907));
  expect((await writer.commit(recovered.draft)).status).toBe(WriteStatus.Durable);
  return { writer, files, base };
}
async function query(env: Awaited<ReturnType<typeof setup>>, observation: DeviceStateObservation, id: number,
  registered = true, origin_instance = instance, requested_page?: number, requested_version?: number) {
  const operation_id = fixtureId(1000 + id), correlation = { operation_id, communication_generation: generation, pico_request_id: id };
  const resource = observation.kind === ObservationKind.SystemState ? DeviceResource.System : DeviceResource.Uv;
  const identity = { operation_id, originating_service_instance_id: origin_instance, originating_communication_generation: generation,
    observed_communication_generation: generation, pico_request_id: id, observed_at: "2026-01-01T00:00:00.000Z" };
  const result = observation.kind === ObservationKind.Terminal ? observation.result : null;
  const command: NativeCommandDescription = result === null ? { operation: NativeOperation.State, params: { resource } }
    : result.operation === NativeOperation.Capabilities ? { operation: NativeOperation.Capabilities, params: { page: requested_page ?? result.payload.page } }
    : { operation: NativeOperation.Halt, params: { target_id: 0, state_version: requested_version ?? 2 } };
  const intent: FactDraft = { event_type: JournalEventType.SendIntent, correlation, payload: { operation_id, unit_id: null,
    command, communication_generation: generation, pico_request_id: id,
    frame: JSON.stringify(command), resources: [], member_effects: [], reservation_commit_ids: [], target_operation_id: null,
    snapshot_refs: { config_hash: "0".repeat(64), layout_hash: "0".repeat(64), calibration_hash: "0".repeat(64) } } };
  expect((await env.writer.recordFact(intent)).status).toBe(WriteStatus.Durable);
  if (registered) expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...identity, fact_key: `${operation_id}/registered`, evidence_id: fixtureId(2000 + id) } })).status).toBe(WriteStatus.Durable);
  const fact = { ...identity, fact_key: `${operation_id}/state`, evidence_id: fixtureId(3000 + id), observation };
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation, payload: fact });
  if (saved.status !== WriteStatus.Durable) throw new Error("State fact was not durable.");
  return prepareDeviceStateCommit({ device: env.writer.readDevice(device_id)!, evidence: { event_id: saved.receipt.event_id, fact }, commit_id: fixtureId(4000 + id) });
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
describe("新鲜设备状态原子提交", () => {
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
  it("无活动停止刷盘后发布UV停止依据，拒绝未确认及意图版本不符并可重放", async () => {
    const env = await setup();
    expect((await env.writer.commit(await query(env, system, 1))).status).toBe(WriteStatus.Durable);
    const before = env.writer.readDevice(device_id)!, inventory = env.writer.readInventory(fixtureId(44));
    const halt: Extract<DeviceStateObservation, { kind: ObservationKind.Terminal }> = { kind: ObservationKind.Terminal, result: {
      operation: NativeOperation.Halt, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Board,
      payload: { target_id: 0, state_version: 4, mode: MotionMode.Hold, b1_stop_state: StopState.Confirmed, b2_stop_state: StopState.Confirmed,
        target_operation: ResultPresence.None, target_phase: ResultPresence.None, target_result_code: ResultPresence.None, target_data: null } } };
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
  it("状态同步失败保留恢复值并冻结后续写入", async () => {
    const env = await setup(), draft = await query(env, system, 1), before = env.writer.readDevice(device_id);
    env.files.throwSync = true;
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
    expect(env.writer.readDevice(device_id)).toEqual(before);
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.StorageFault);
  });
});
