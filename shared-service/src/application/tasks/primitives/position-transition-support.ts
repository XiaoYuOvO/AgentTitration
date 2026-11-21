import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../../contracts/src/device-state-commit.js";
import type { DeviceStateEvidence } from "../../../../../contracts/src/device-state-commit.js";
import { DeviceUnitSchema, ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ActionContext, SavedActionFact } from "../../actions/action-command.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../../device/prepare-device-state.js";

export enum WaterPositionErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed", InvalidFact = "invalid_fact" }
export class WaterPositionError extends Error {
  constructor(readonly code: WaterPositionErrorCode, options?: ErrorOptions) { super(code, options); this.name = "WaterPositionError"; }
}
export type PositionTransition = Readonly<{ phase: EffectCommitPhase;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>];
  input_event_ids: readonly string[]; settlement_keys: readonly [string]; action_result: null }>;
export type PositionDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedPositionObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
export type PositionTransitionInput = Pick<ActionContext, "task" | "device" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }>; parent_node_id?: string }>;
type PositionOperation = NativeOperation.MoveXy | NativeOperation.MoveZ | NativeOperation.RackMove;
type PositionAxis = DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Rack;
export type PositionUnit<P extends ActionProgress = ActionProgress> = DeviceUnit & Readonly<{ next_progress: P; command: NativeCommandOf<PositionOperation> }>;
const validId = createValidator(Uuid), validEvidence = createValidator(DeviceStateEvidenceSchema), validUnit = createValidator(DeviceUnitSchema);
const validTask = createValidator(SimulationTaskEntitySchema), validDevice = createValidator(SimulationDeviceEntitySchema);
export function requirePosition(condition: boolean, code = WaterPositionErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPositionError(code); }
export function nextPositionVersion(value: number): number { requirePosition(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
function timestamp(now_ms: number): string { requirePosition(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requirePosition(Number.isFinite(date.getTime())); return date.toISOString(); }
export function positionIdentity(identity: PositionTransitionInput["execution_identity"]): NonNullable<PositionTransitionInput["execution_identity"]> {
  requirePosition(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), WaterPositionErrorCode.InvalidIdentity); return identity;
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: StateCertainty.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservePhysical<T>(physical: PhysicalEvidence & Readonly<{ value: T }>, version: number) {
  return { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
    unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: physical.value, basis: physical.basis,
      evidence_ids: physical.evidence_ids, device_state_version: physical.device_state_version } } as const;
}
abstract class PositionAxisSelector { abstract readonly axes: readonly PositionAxis[]; }
class XyAxisSelector extends PositionAxisSelector { override readonly axes = Object.freeze([DeviceResource.X, DeviceResource.Y] as const); }
class ZAxisSelector extends PositionAxisSelector { override readonly axes = Object.freeze([DeviceResource.Z] as const); }
class RackAxisSelector extends PositionAxisSelector { override readonly axes = Object.freeze([DeviceResource.Rack] as const); }
const axisSelectors: Readonly<Record<PositionOperation, PositionAxisSelector>> = Object.freeze({
  [NativeOperation.MoveXy]: new XyAxisSelector(), [NativeOperation.MoveZ]: new ZAxisSelector(), [NativeOperation.RackMove]: new RackAxisSelector(),
});
export function positionResources(command: PositionUnit["command"]): readonly PositionAxis[] { return axisSelectors[command.operation].axes; }
export function reservePositionDevice(device: SimulationDeviceEntity, command: PositionUnit["command"]): SimulationDeviceEntity {
  const version = nextPositionVersion(device.value.device_state_version), resources = { ...device.value.resources };
  for (const axis of positionResources(command)) {
    const previous = resources[axis];
    resources[axis] = { ...previous,
      position: previous.position.knowledge === StateCertainty.Known ? reservePhysical(previous.position, version) : previous.position,
      board_position: previous.board_position.knowledge === StateCertainty.Known ? reservePhysical(previous.board_position, version) : previous.board_position,
      stopped: previous.stopped.knowledge === StateCertainty.Known ? reservePhysical(previous.stopped, version) : previous.stopped };
  }
  return { ...device, version: nextPositionVersion(device.version), value: { ...device.value, device_state_version: version, resources } };
}
export function updatedPositionTask(task: SimulationTaskEntity, progress: ActionProgress, inflight_unit: PositionUnit | null, now_ms: number): SimulationTaskEntity {
  return { ...task, version: nextPositionVersion(task.version), value: { ...task.value, task_version: nextPositionVersion(task.value.task_version),
    progress_seq: nextPositionVersion(task.value.progress_seq), updated_at: timestamp(now_ms), progress, inflight_unit } };
}
export function createPositionUnit<P extends ActionProgress>(task: SimulationTaskEntity, next_progress: P, node_id: string,
  command: PositionUnit["command"], dependency_versions: DependencyVersions, identity: NonNullable<PositionTransitionInput["execution_identity"]>): PositionUnit<P> {
  const unit: PositionUnit<P> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: identity.unit_id, operation_id: identity.operation_id,
    node_id, plan_revision: task.value.plan_revision, command, dependency_versions, next_progress,
    member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None, source_id: null, batch_id: null,
      calibration_id: null, calibration_version: null, requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }] });
  requirePosition(validUnit(unit).valid); return unit;
}
export function positionTransition(phase: EffectCommitPhase, unit: PositionUnit, before: Pick<ActionContext, "task" | "device">,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, event_ids: readonly string[]): PositionTransition {
  requirePosition(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids: event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
function checkedEvidence(unit: PositionUnit, device: SimulationDeviceEntity, binding: PositionDispatchBinding, saved: SavedPositionObservation): DeviceStateEvidence {
  const { fact, receipt } = saved, { event_id, ...body } = fact, checked = validEvidence({ event_id, fact: body });
  requirePosition(checked.valid && event_id === receipt.event_id, WaterPositionErrorCode.InvalidFact);
  const evidence = checked.value;
  requirePosition(binding.unit_id === unit.unit_id && binding.operation_id === unit.operation_id
    && binding.communication_generation === device.value.communication_generation, WaterPositionErrorCode.InvalidIdentity);
  requirePosition(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, WaterPositionErrorCode.InvalidFact);
  requirePosition(evidence.fact.observation.kind === ObservationKind.Terminal && evidence.fact.observation.result.result_code === TerminalCode.Ok, WaterPositionErrorCode.InvalidFact);
  requirePosition(deviceStateCommandMatches(unit.command, evidence.fact.observation, device.value), WaterPositionErrorCode.InvalidFact); return evidence;
}
export function projectPositionDevice(before: SimulationDeviceEntity, current: SimulationDeviceEntity, unit: PositionUnit,
  binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): SimulationDeviceEntity {
  requirePosition(validId(commit_id).valid, WaterPositionErrorCode.InvalidIdentity);
  const baseline = { ...before, version: current.version, value: { ...before.value, device_state_version: current.value.device_state_version } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  try { return prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement; }
  catch (cause) { throw new WaterPositionError(WaterPositionErrorCode.InvalidFact, { cause }); }
}
