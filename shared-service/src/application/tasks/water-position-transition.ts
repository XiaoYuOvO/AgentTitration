import { WaterStage } from "../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateEvidence } from "../../../../contracts/src/device-state-commit.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { ActionContext, SavedActionFact } from "../actions/action-command.js";
import { nextTransferPosition, positionDependencyVersions } from "../actions/transfer-position.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../device/prepare-device-state.js";

export enum WaterPositionErrorCode {
  InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact",
}
export class WaterPositionError extends Error {
  constructor(readonly code: WaterPositionErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterPositionError"; }
}
type TaskChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>;
type DeviceChange = Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>;
export type WaterPositionTransition = Readonly<{
  phase: EffectCommitPhase; changes: readonly [TaskChange, DeviceChange];
  input_event_ids: readonly string[]; settlement_keys: readonly [string]; action_result: null;
}>;
export type PositionDispatchBinding = Readonly<{
  operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number;
}>;
export type SavedPositionObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
export type WaterPositionInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{
  execution_identity?: Readonly<{ unit_id: string; operation_id: string }>;
}>;
type WaterParent = Extract<WaterProgress, { completed: false }>;
type PositionOperation = NativeOperation.MoveXy | NativeOperation.MoveZ;
type PositionAxis = DeviceResource.X | DeviceResource.Y | DeviceResource.Z;
type TargetTransfer = TransferProgress & Readonly<{ location: Extract<TransferProgress["location"], { kind: TransferLocationKind.Target }> }>;
type WaterPositionUnit = DeviceUnit & Readonly<{ next_progress: WaterParent; command: NativeCommandOf<PositionOperation> }>;
const validId = createValidator(Uuid), validEvidence = createValidator(DeviceStateEvidenceSchema);
const validUnit = createValidator(DeviceUnitSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema);
function requirePosition(condition: boolean, code = WaterPositionErrorCode.InvalidState): asserts condition {
  if (!condition) throw new WaterPositionError(code);
}
function nextVersion(value: number): number {
  requirePosition(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1;
}
function timestamp(now_ms: number): string {
  requirePosition(Number.isSafeInteger(now_ms)); const date = new Date(now_ms);
  requirePosition(Number.isFinite(date.getTime())); return date.toISOString();
}
function phaseMatches(parent: WaterParent, transfer: TransferProgress): boolean {
  return (parent.stage === WaterStage.Target && [TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(transfer.stage))
    || (parent.stage === WaterStage.Dispense && transfer.stage === TransferStage.LiftAfter && transfer.confirmed_steps === transfer.selected_steps);
}
function checkSource(snapshot: SimulationSnapshot, transfer: TransferProgress): void {
  const sources = snapshot.sources.filter(source => source.source_id === snapshot.bindings.valve_water), source = sources[0];
  const calibration = snapshot.calibrations.SYRINGE;
  requirePosition(sources.length === 1 && source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  requirePosition(transfer.source_id === source.source_id && transfer.batch_id === source.batch_id
    && transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
}
export function waterPositionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): Readonly<{ parent: WaterParent; transfer: TargetTransfer }> {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  requirePosition(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  requirePosition(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed);
  requirePosition(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null);
  const transfer = parent.transfer_progress;
  requirePosition(transfer !== null && transfer.pending_unit_id === null && phaseMatches(parent, transfer));
  requirePosition(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target
    && transfer.location.tube_id === action.target_tube);
  checkSource(definition.snapshot, transfer);
  return { parent, transfer: { ...transfer, location: transfer.location } };
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: PhysicalKnowledge.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservePhysical<T>(physical: PhysicalEvidence & Readonly<{ value: T }>, version: number) {
  return { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
    unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: physical.value, basis: physical.basis,
      evidence_ids: physical.evidence_ids, device_state_version: physical.device_state_version } } as const;
}
abstract class PositionAxisSelector { abstract readonly axes: readonly PositionAxis[]; }
class XyAxisSelector extends PositionAxisSelector { override readonly axes = Object.freeze([DeviceResource.X, DeviceResource.Y] as const); }
class ZAxisSelector extends PositionAxisSelector { override readonly axes = Object.freeze([DeviceResource.Z] as const); }
const axisSelectors: Readonly<Record<PositionOperation, PositionAxisSelector>> = Object.freeze({
  [NativeOperation.MoveXy]: new XyAxisSelector(), [NativeOperation.MoveZ]: new ZAxisSelector(),
});
function reservedDevice(device: SimulationDeviceEntity, command: WaterPositionUnit["command"]): SimulationDeviceEntity {
  const version = nextVersion(device.value.device_state_version), resources = { ...device.value.resources };
  for (const axis of axisSelectors[command.operation].axes) {
    const previous = resources[axis];
    resources[axis] = { ...previous,
      position: previous.position.knowledge === PhysicalKnowledge.Known ? reservePhysical(previous.position, version) : previous.position,
      board_position: previous.board_position.knowledge === PhysicalKnowledge.Known ? reservePhysical(previous.board_position, version) : previous.board_position,
      stopped: previous.stopped.knowledge === PhysicalKnowledge.Known ? reservePhysical(previous.stopped, version) : previous.stopped };
  }
  return { ...device, version: nextVersion(device.version), value: { ...device.value, device_state_version: version, resources } };
}
export function updatedWaterPositionTask(task: SimulationTaskEntity, progress: WaterParent, inflight_unit: WaterPositionUnit | null, now_ms: number): SimulationTaskEntity {
  return { ...task, version: nextVersion(task.version), value: { ...task.value,
    task_version: nextVersion(task.value.task_version), progress_seq: nextVersion(task.value.progress_seq), updated_at: timestamp(now_ms), progress, inflight_unit } };
}
function transition(phase: EffectCommitPhase, unit: WaterPositionUnit, before: Pick<ActionContext, "task" | "device">,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, event_ids: readonly string[]): WaterPositionTransition {
  requirePosition(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids: event_ids,
    settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
      { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
      { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
    ] });
}
function checkedEvidence(unit: WaterPositionUnit, device: SimulationDeviceEntity, binding: PositionDispatchBinding, saved: SavedPositionObservation): DeviceStateEvidence {
  const { fact, receipt } = saved, { event_id, ...body } = fact, checked = validEvidence({ event_id, fact: body });
  requirePosition(checked.valid && event_id === receipt.event_id, WaterPositionErrorCode.InvalidFact);
  const evidence = checked.value;
  requirePosition(binding.unit_id === unit.unit_id && binding.operation_id === unit.operation_id
    && binding.communication_generation === device.value.communication_generation, WaterPositionErrorCode.InvalidIdentity);
  requirePosition(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, WaterPositionErrorCode.InvalidFact);
  requirePosition(evidence.fact.observation.kind === ObservationKind.Terminal && evidence.fact.observation.result.result_code === TerminalCode.Ok,
    WaterPositionErrorCode.InvalidFact);
  requirePosition(deviceStateCommandMatches(unit.command, evidence.fact.observation, device.value), WaterPositionErrorCode.InvalidFact);
  return evidence;
}
export class WaterPositionReservation {
  private constructor(private readonly before: Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>,
    readonly unit: WaterPositionUnit, readonly reservation: WaterPositionTransition) { Object.freeze(this); }
  get resources(): readonly PositionAxis[] { return axisSelectors[this.unit.command.operation].axes; }
  static create(input: WaterPositionInput, fixed?: ValidatedTaskDefinition): WaterPositionReservation {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task);
    requirePosition(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); requirePosition(task !== undefined);
    const before = immutableCopy({ task, device: input.device }), { parent, transfer } = waterPositionProgress(before.task, definition), identity = input.execution_identity;
    requirePosition(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), WaterPositionErrorCode.InvalidIdentity);
    const dependencies = parent.dependency_versions;
    if (dependencies.device_state_version === null) requirePosition(sameValue(dependencies, { device_state_version: null,
      resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] }));
    const decision = nextTransferPosition(definition, { device: before.device, progress: transfer, request: transfer.location,
      expected_dependencies: dependencies.device_state_version === null ? null : dependencies });
    requirePosition(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed);
    const next: WaterParent = { ...parent, node_index: nextVersion(parent.node_index), dependency_versions: decision.dependency_versions,
      transfer_progress: decision.next_progress, pending_unit_id: null };
    const unit: WaterPositionUnit = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id,
      operation_id: identity.operation_id, node_id: transfer.node_id, plan_revision: task.value.plan_revision,
      command: decision.command, dependency_versions: decision.dependency_versions, next_progress: next,
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None, source_id: null, batch_id: null,
        calibration_id: null, calibration_version: null, requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }] });
    requirePosition(validUnit(unit).valid);
    const pending: WaterParent = { ...parent, pending_unit_id: unit.unit_id, dependency_versions: decision.dependency_versions,
      transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new WaterPositionReservation(before, unit, transition(EffectCommitPhase.Reserve, unit, before,
      updatedWaterPositionTask(task, pending, unit, input.now_ms), reservedDevice(before.device, unit.command), []));
  }
  settle(current: Pick<ActionContext, "task" | "device" | "now_ms">, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): WaterPositionTransition {
    const [taskChange, deviceChange] = this.reservation.changes;
    requirePosition(sameValue(current.task, taskChange.replacement) && sameValue(current.device, deviceChange.replacement));
    requirePosition(validId(commit_id).valid, WaterPositionErrorCode.InvalidIdentity);
    const baseline = { ...this.before.device, version: current.device.version, value: { ...this.before.device.value,
      device_state_version: current.device.value.device_state_version } };
    const evidence = checkedEvidence(this.unit, baseline, binding, saved);
    let device: SimulationDeviceEntity;
    try { device = prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement; }
    catch (cause) { throw new WaterPositionError(WaterPositionErrorCode.InvalidFact, { cause }); }
    const progress: WaterParent = { ...this.unit.next_progress, dependency_versions: positionDependencyVersions(device) };
    return transition(EffectCommitPhase.Settle, this.unit, current, updatedWaterPositionTask(current.task, progress, null, current.now_ms), device, [evidence.event_id]);
  }
}
