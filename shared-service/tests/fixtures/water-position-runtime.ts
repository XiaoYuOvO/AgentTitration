import { TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createHash, randomUUID } from "node:crypto";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState } from "../../../contracts/src/simulation-device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { WaterPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import type { WaterPositionExecutorOptions } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulatedPico } from "../../src/infrastructure/simulation/simulated-pico.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { ByteWriteOutcome, DeviceTicketStatus, SynchronizationStatus } from "../../src/ports/device.js";
import type { ByteTransport } from "../../src/ports/device.js";
import { fixtureId } from "./action-context.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { createWaterPositionContext, waterPositionBinding as binding } from "./water-position.js";
import { seedWaterPosition } from "./water-position-store.js";

function nativeTransport() {
  let clock = 1000, closed = false;
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const pico = new SimulatedPico(bytes => { for (const listener of listeners) listener(bytes.slice()); }, 20);
  const transport: ByteTransport = {
    async write(bytes) {
      if (closed) return { outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code: "closed" };
      const copy = bytes.slice(); queueMicrotask(() => { if (closed) return; pico.receive(copy, clock); clock += 25; pico.tick(clock); });
      return { outcome: ByteWriteOutcome.Written, bytes_written: bytes.byteLength, code: null };
    },
    onBytes(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, onClose: () => () => {},
    async close() { closed = true; listeners.clear(); },
  };
  return { transport, now: () => clock };
}
function referenceCounter(axis: ResourcePhysicalState, position: number): ResourcePhysicalState {
  if (axis.board_position.knowledge !== StateCertainty.Known || axis.position.knowledge !== StateCertainty.Known) throw new Error("Known reference required.");
  return { ...axis, position: { ...axis.position, value: position }, board_position: { ...axis.board_position, value: 0 } };
}
export async function waterPositionRuntime(worker = false, initial: Readonly<{ z?: number; unreferenced_z?: boolean; target_xy?: boolean; missing_versions?: boolean; prepare_valve?: boolean; syringe_position?: number; water_position?: number; rack_position?: number; water_entry?: boolean; empty_syringe?: boolean; capacity_nl?: string; total_steps?: number; following_wait?: boolean; device_only?: boolean; accepted_only?: boolean; operation_delay_ms?: number }> = {}, seed?: ActionContext) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), segment = fixtureId(1800);
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: segment, enable_simulation_commits: true });
  const policy = new JournalDevicePolicy({ writer, service_instance_id: binding.service_instance_id });
  let base = seed ?? createWaterPositionContext();
  if (initial.capacity_nl !== undefined) {
    const { content_hash: _hash, ...original } = base.task.value.snapshot, content = { ...original, actions: { ...original.actions, syringe_capacity_nl: initial.capacity_nl } };
    base = { ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  }
  if (initial.total_steps !== undefined) base = { ...base, task: { ...base.task, value: { ...base.task.value,
    plan: { ...base.task.value.plan, move_list: [{ action: ActionType.Water, volume_ml: initial.total_steps * 25 / 1000000, target_tube: 0 }] },
    budgets: base.task.value.budgets.map(budget => ({ ...budget, budget_nl: (initial.total_steps! * 25).toString() })) } } };
  if (initial.following_wait) base = { ...base, task: { ...base.task, value: { ...base.task.value, action_ids: [...base.task.value.action_ids, fixtureId(2000)],
    plan: { ...base.task.value.plan, move_list: [...base.task.value.plan.move_list, { action: ActionType.Wait, seconds: 1 }] } } } };
  const definition = ValidatedTaskDefinition.create(base.task);
  if (!definition) throw new Error("Fixture task unavailable.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
  const x = initial.target_xy ? target.x_steps : 10, y = initial.target_xy ? target.y_steps : -20, z = initial.z ?? 100;
  const snapshot = base.task.value.snapshot, hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  const snapshot_refs = { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) };
  const local = nativeTransport(), now = worker ? Date.now : local.now;
  const transport = worker ? createSimulatedByteTransport({ worker_entry: new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url), operation_delay_ms: initial.operation_delay_ms ?? 20 }) : local.transport;
  const port = createDevicePort({ registry: createNativeCommandRegistry(), policy, transport, now, ack_timeout_ms: 2000 });
  try {
    const synchronized = await port.synchronize(); if (synchronized.status !== SynchronizationStatus.Synchronized) throw new Error("Synchronization failed.");
    async function command(command: NativeCommandDescription) {
      const operation_id = randomUUID(), correlation = { operation_id }, ticket = port.submit({ operation_id, unit_id: null, command, correlation,
        resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered || (await policy.recordRegistered(registered, correlation)).status !== WriteStatus.Durable) throw new Error("Registration failed.");
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.result_code !== TerminalCode.Ok) throw new Error("Preparation failed.");
      return terminal.result;
    }
    for (const [resource, position_steps] of [[DeviceResource.X, x], [DeviceResource.Y, y], [DeviceResource.Z, z]] as const) {
      if (resource === DeviceResource.Z && initial.unreferenced_z) continue;
      await command({ operation: NativeOperation.Reference, params: { resource, position_steps, resource_version: 1 } });
    }
    let prepared = base.device;
    if (initial.rack_position !== undefined) {
      const reference = await command({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Rack, position_steps: initial.rack_position, resource_version: 1 } });
      if (reference.operation !== NativeOperation.Reference || reference.payload.reference_steps !== initial.rack_position) throw new Error("RACK reference unavailable.");
      prepared = { ...prepared, value: { ...prepared.value, resources: { ...prepared.value.resources,
        RACK: { ...referenceCounter(base.device.value.resources.RACK, initial.rack_position), resource_version: reference.payload.resource_version } } } };
    }
    if (initial.syringe_position !== undefined) {
      const reference = await command({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Syringe, position_steps: initial.syringe_position, resource_version: 1 } });
      if (reference.operation !== NativeOperation.Reference || reference.payload.reference_steps !== initial.syringe_position) throw new Error("Syringe reference unavailable.");
      prepared = { ...prepared, value: { ...prepared.value, capabilities: { ...prepared.value.capabilities, SYRINGE: base.device.value.capabilities.X },
        resources: { ...prepared.value.resources, SYRINGE: { ...referenceCounter(base.device.value.resources.X, initial.syringe_position), resource_version: reference.payload.resource_version } } } };
    }
    if (initial.water_position !== undefined) {
      const reference = await command({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Water, position_steps: initial.water_position, resource_version: 1 } });
      if (reference.operation !== NativeOperation.Reference || reference.payload.reference_steps !== initial.water_position) throw new Error("WATER reference unavailable.");
      prepared = { ...prepared, value: { ...prepared.value, capabilities: { ...prepared.value.capabilities, WATER: { ...base.device.value.capabilities.X }, PAR_SYRINGE_WATER: { ...base.device.value.capabilities.X } },
        resources: { ...prepared.value.resources, WATER: { ...referenceCounter(base.device.value.resources.X, initial.water_position), resource_version: reference.payload.resource_version } } } };
    }
    const system = await command({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || !("state_version" in system.payload)) throw new Error("System unavailable.");
    const armed = await command({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
    if (armed.operation !== NativeOperation.Arm) throw new Error("ARM unavailable.");
    if (initial.prepare_valve) {
      const valve = await command({ operation: NativeOperation.Valve, params: { pulse_width_us: 500, settle_ms: 0, valve_version: 1 } }), path = base.device.value.liquid_path;
      if (valve.operation !== NativeOperation.Valve || valve.payload.applied_us === null || valve.payload.valve_version === null
        || path.knowledge !== StateCertainty.Known || path.valve.output_us.knowledge !== StateCertainty.Known) throw new Error("Valve unavailable.");
      prepared = { ...prepared, value: { ...prepared.value, capabilities: { ...prepared.value.capabilities, VALVE: base.device.value.capabilities.X },
        liquid_path: { ...path, valve: { ...path.valve, valve_version: valve.payload.valve_version, output_us: { ...path.valve.output_us, value: valve.payload.applied_us } } } } };
    }
    if (initial.empty_syringe) {
      const path = prepared.value.liquid_path;
      if (path.knowledge !== StateCertainty.Known) throw new Error("Known syringe contents required.");
      prepared = { ...prepared, value: { ...prepared.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } };
    }
    const entry = initial.water_entry ? { ...base, task: { ...base.task, value: { ...base.task.value, progress: null,
      budgets: base.task.value.budgets.map(budget => ({ ...budget, used_steps: "0", reserved_steps: "0" })) } } } : base;
    const progress = entry.task.value.progress;
    const task = initial.prepare_valve && progress !== null && progress.dependency_versions.valve_version !== null
      ? { ...entry.task, value: { ...entry.task.value, progress: { ...progress,
        dependency_versions: { ...progress.dependency_versions, valve_version: prepared.value.liquid_path.valve.valve_version } } } } : entry.task;
    const input = await seedWaterPosition(writer, { ...entry, task, device: { ...prepared, value: { ...prepared.value,
      communication_generation: synchronized.communication_generation, protocol_state_version: armed.payload.state_version, platform_version: initial.missing_versions ? null : base.device.value.platform_version,
      resources: { ...prepared.value.resources, X: referenceCounter(base.device.value.resources.X, x), Y: referenceCounter(base.device.value.resources.Y, y),
        Z: { ...referenceCounter(base.device.value.resources.Z, z), resource_version: initial.missing_versions ? null : base.device.value.resources.Z.resource_version } } } } }, initial.device_only, initial.accepted_only);
    const options: WaterPositionExecutorOptions = { store: writer, device: port, recorder: policy, authorization: () => policy.authorization(),
      service_instance_id: binding.service_instance_id, device_id: input.device.entity_id, snapshot_refs, now };
    const position = new WaterPositionExecutor(options), query = new WaterPositionQueryExecutor(options);
    const identity = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) };
    let anchor = { position_operation_id: "", position_commit_id: "" };
    const current = () => ({ task: writer.readTask(input.task.entity_id)!, device: writer.readDevice(input.device.entity_id)!, now_ms: now() });
    const queryRequest = () => ({ task_id: input.task.entity_id, expected_task_version: current().task.value.task_version, identity,
      unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
    async function motion() {
      const execution_identity = { unit_id: randomUUID(), operation_id: randomUUID() }, settle_commit_id = randomUUID();
      const result = await position.execute({ task_id: input.task.entity_id, expected_task_version: current().task.value.task_version, identity,
        execution_identity, reserve_commit_id: randomUUID(), settle_commit_id, correlation: {} });
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Motion failed: ${result.code}`);
      anchor = { position_operation_id: execution_identity.operation_id, position_commit_id: settle_commit_id };
    }
    return { files, codec, writer, policy, port, input, options, query, position, current, queryRequest, motion, command, segment };
  } catch (error) { await port.close(); throw error; }
}
