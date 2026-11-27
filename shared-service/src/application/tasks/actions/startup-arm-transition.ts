import { reservePhysical, deviceBoundarySettlement } from "../primitives/index.js";
import { startupNextCommand, type StartupPreparationCommand, type StartupInspectionInput } from "../../actions/basic/index.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import { TerminalCode, type SystemState } from "../../../../../contracts/src/device-results.js";
import type { ActiveStartupProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { StartupStage } from "../../../../../contracts/src/action-progress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../../contracts/src/device-state-commit.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../../contracts/src/execution-unit.js";
import type { DurableReceipt, SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDevice, SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { deviceStateCommandMatches, observedDeviceState } from "../../device/prepare-device-state.js";
import { nextStartupVersion as next, startupTaskTimestamp, StartupTaskContext } from "./startup-task-context.js";

export enum StartupArmErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class StartupArmError extends Error {
  constructor(readonly code: StartupArmErrorCode) { super(code); this.name = "StartupArmError"; }
}
function check(condition: boolean, code = StartupArmErrorCode.InvalidState): asserts condition { if (!condition) throw new StartupArmError(code); }
export type StartupArmInput = StartupInspectionInput & Readonly<{ preparation?: boolean; parent_node_id: string; arm_node_id: string; execution_identity: Readonly<{ unit_id: string; operation_id: string }> }>;
export type StartupArmDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedStartupArmObservation = Readonly<{ fact: SavedDeviceFact; receipt: DurableReceipt }>;
export type StartupArmTransition = Readonly<{ preparation: boolean; phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>] }>;
export type ArmUnit = DeviceUnit & Readonly<{ command: StartupPreparationCommand; next_progress: ActiveStartupProgress }>;
const validId = createValidator(Uuid), validDevice = createValidator(SimulationDeviceEntitySchema), validTask = createValidator(SimulationTaskEntitySchema);
const validUnit = createValidator(DeviceUnitSchema), validEvidence = createValidator(DeviceStateEvidenceSchema);
function readyDevice(device: SimulationDeviceEntity, preparation: boolean): SimulationDeviceEntity {
  check(validDevice(device).valid && device.entity_id === device.value.device_id);
  const current = device.value;
  check(current.comm_state === CommunicationState.Synced && current.communication_generation !== null && current.protocol_state_version !== null
    && current.armed.knowledge === StateCertainty.Known && (preparation || (current.mode === MotionMode.Unarmed && current.armed.value === false))
    && current.unresolved_effects.length === 0, StartupArmErrorCode.PreconditionFailed);
  return immutableCopy(device);
}
export function reservedStartupDeviceChanges(device: SimulationDeviceEntity, command: StartupPreparationCommand): Partial<Omit<SimulationDevice, "mock" | "device_mode" | "hardware_verified">> {
  const armed = device.value.armed, version = next(device.value.device_state_version); check(armed.knowledge === StateCertainty.Known);
  const z = device.value.resources.Z;
  const home = command.operation === NativeOperation.Home ? { platform_version: null, resources: { ...device.value.resources, Z: { ...z,
    resource_version: null, reference: z.reference.knowledge === StateCertainty.Known ? reservePhysical(z.reference, version) : z.reference,
    position: z.position.knowledge === StateCertainty.Known ? reservePhysical(z.position, version) : z.position,
    board_position: z.board_position.knowledge === StateCertainty.Known ? reservePhysical(z.board_position, version) : z.board_position,
    stopped: z.stopped.knowledge === StateCertainty.Known ? reservePhysical(z.stopped, version) : z.stopped } } } : {};
  return { ...home, device_state_version: version, protocol_state_version: null, mode: null,
    armed: { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
      unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: armed.value, basis: armed.basis,
        evidence_ids: armed.evidence_ids, device_state_version: armed.device_state_version } } };
}
function unit(context: StartupTaskContext, device: SimulationDeviceEntity, input: StartupArmInput): ArmUnit {
  const identity = input.execution_identity;
  check([identity.unit_id, identity.operation_id, input.arm_node_id].every(id => validId(id).valid), StartupArmErrorCode.InvalidIdentity);
  check(device.value.protocol_state_version !== null);
  const command = input.preparation ? startupNextCommand(context.definition, device.value) : { operation: NativeOperation.Arm,
    params: { state_version: device.value.protocol_state_version, profile_version: context.definition.snapshot.profile_version } } as const;
  check(command !== null, StartupArmErrorCode.PreconditionFailed);
  const result: ArmUnit = { schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: input.arm_node_id,
    plan_revision: context.task.value.plan_revision, dependency_versions: { ...context.progress.dependency_versions, device_state_version: device.value.device_state_version },
    command,
    next_progress: context.progress, member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None, source_id: null, batch_id: null,
      calibration_id: null, calibration_version: null, requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }] };
  check(validUnit(result).valid); return immutableCopy(result);
}
function updatedTask(task: SimulationTaskEntity, progress: ActiveStartupProgress, inflight_unit: ArmUnit | null, now: string): SimulationTaskEntity {
  return { ...task, version: next(task.version), value: { ...task.value, progress, inflight_unit, updated_at: now,
    task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq) } };
}
function transition(preparation: boolean, phase: EffectCommitPhase, execution: ArmUnit, before: Pick<StartupInspectionInput, "task" | "device">,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, event_ids: readonly string[]): StartupArmTransition {
  check(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ preparation, phase, action_result: null, input_event_ids: event_ids, settlement_keys: [singleMemberSettlementKey(execution.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
const zResources = Object.freeze([DeviceResource.Z] as const), systemResources = Object.freeze([DeviceResource.System] as const);
export function startupArmIntent(input: StartupArmInput, fixed?: ValidatedTaskDefinition) {
  const context = StartupTaskContext.create(input, input.parent_node_id, fixed), device = readyDevice(input.device, !!input.preparation), execution = unit(context, device, input);
  const stage = execution.command.operation === NativeOperation.Enable ? StartupStage.Enable
    : execution.command.operation === NativeOperation.Home || execution.command.operation === NativeOperation.State ? StartupStage.Reference : StartupStage.Arm;
  const pending: ActiveStartupProgress = { ...context.progress, stage, pending_unit_id: execution.unit_id, dependency_versions: execution.dependency_versions };
  return { context, device, execution, pending };
}
export function startupArmResources(command: StartupPreparationCommand) {
  if (command.operation === NativeOperation.State) return [command.params.resource] as const;
  return command.operation === NativeOperation.Home ? zResources : systemResources;
}
function quiescentSystemState(state: SystemState) {
  return !state.active_count && !state.active_id && !state.active_control_id && state.fault_code === "NONE"
    && (state.mode === MotionMode.Idle && state.armed || state.mode === MotionMode.Unarmed && !state.armed);
}
function startupObservation(command: StartupPreparationCommand, saved: SavedStartupArmObservation, before: SimulationDevice) {
  const { event_id, ...fact } = saved.fact, { observation } = fact;
  let evidence = fact;
  if (command.operation === NativeOperation.State) {
    check(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.State
      && observation.result.result_code === TerminalCode.Ok, StartupArmErrorCode.InvalidFact);
    const resource = command.params.resource, payload = observation.result.payload;
    if (resource === DeviceResource.System) {
      check("active_count" in payload && quiescentSystemState(payload), StartupArmErrorCode.InvalidFact);
      evidence = { ...fact, observation: { kind: ObservationKind.SystemState, state: payload } };
    } else if (resource === DeviceResource.Platform) {
      check("platform_version" in payload, StartupArmErrorCode.InvalidFact);
    } else {
      check("resource_version" in payload && !payload.busy, StartupArmErrorCode.InvalidFact);
      const previous = before.resources[resource];
      if (resource === DeviceResource.Z && previous.reference.value === ReferenceKind.Home && previous.position.value === 0 && previous.resource_version === null)
        check(payload.ref_kind === ReferenceKind.Home && payload.estimated_steps === 0, StartupArmErrorCode.InvalidFact);
      evidence = { ...fact, observation: { kind: ObservationKind.ResourceState, resource, state: payload } };
    }
  }
  const checked = validEvidence({ event_id, fact: evidence });
  check(checked.valid && saved.receipt.event_id === event_id, StartupArmErrorCode.InvalidFact);
  return { evidence: checked.value, fact };
}
export function settledStartupDeviceChanges(before: SimulationDeviceEntity, current: SimulationDeviceEntity, unit: ArmUnit,
  binding: StartupArmDispatchBinding, saved: SavedStartupArmObservation, commit_id: string) {
  const { evidence, fact } = startupObservation(unit.command, saved, before.value);
  check(binding.unit_id === unit.unit_id && binding.operation_id === unit.operation_id
    && binding.communication_generation === before.value.communication_generation, StartupArmErrorCode.InvalidIdentity);
  check(fact.operation_id === binding.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, StartupArmErrorCode.InvalidFact);
  check(deviceStateCommandMatches(unit.command, evidence.fact.observation, before.value), StartupArmErrorCode.InvalidFact);
  const { changes } = observedDeviceState({ device: before, evidence, commit_id }, current);
  return unit.command.operation === NativeOperation.State && unit.command.params.resource === DeviceResource.System
    ? { ...changes, startup_disarm_check: { action_id: unit.next_progress.action_id, device_state_version: changes.device_state_version } } : changes;
}
export class StartupArmReservation {
  get resources() { return startupArmResources(this.unit.command); }
  private constructor(private readonly before: Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>, readonly unit: ArmUnit,
    readonly reservation: StartupArmTransition) { Object.freeze(this); }
  static create(input: StartupArmInput, fixed?: ValidatedTaskDefinition): StartupArmReservation {
    const { context, device, execution, pending } = startupArmIntent(input, fixed);
    const before = immutableCopy({ task: context.task, device });
    const reservedDevice = { ...device, version: next(device.version), value: { ...device.value, ...reservedStartupDeviceChanges(device, execution.command) } };
    return new StartupArmReservation(before, execution, transition(!!input.preparation, EffectCommitPhase.Reserve, execution, before,
      updatedTask(context.running, pending, execution, context.now), reservedDevice, []));
  }
  settle(current: StartupInspectionInput, binding: StartupArmDispatchBinding, saved: SavedStartupArmObservation, commit_id: string): StartupArmTransition {
    const status = deviceBoundarySettlement(this.reservation.changes[0].replacement, current.task);
    check(status !== null && matchesPublishedEntity(current.device, this.reservation.changes[1].replacement));
    const now = startupTaskTimestamp(current.task, current.now_ms); check(validId(commit_id).valid, StartupArmErrorCode.InvalidIdentity);
    const event_id = saved.fact.event_id;
    const changes = settledStartupDeviceChanges(this.before.device, current.device, this.unit, binding, saved, commit_id);
    const device = { ...this.before.device, version: next(current.device.version), value: { ...this.before.device.value, ...changes } };
    const updated = updatedTask(current.task, this.unit.next_progress, null, now);
    const task = { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? now : null } };
    return transition(this.reservation.preparation, EffectCommitPhase.Settle, this.unit, current, task, device, [event_id]);
  }
}
