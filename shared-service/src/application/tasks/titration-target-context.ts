import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationIntakeLiftContext } from "../actions/titration-intake-lift.js";
import { initialTitrationProgress, TitrationInspectionContext, TitrationInspectionError } from "../actions/titration-inspection-context.js";
import type { TitrationSourceInput } from "../actions/titration-source-context.js";
import { TransferPositionError } from "../actions/position-motion.js";
import { requireTitrationRefillSourceState } from "../actions/titration-refill-source-state.js";
import { valveAt } from "../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import { TitrationIntakeError, TitrationIntakeErrorCode as Code, requireTitrationIntake as check } from "./titration-intake-context.js";

export type TitrationTargetInput = TitrationSourceInput & Readonly<{ now_ms: number }>;
type Parent = Extract<TitrationProgress, { completed: false }>;
type TargetPosition = ResolvedTransferPosition & Readonly<{ location: Extract<ResolvedTransferPosition["location"], { kind: TransferLocationKind.Target }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function fixedParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, device: SimulationDeviceEntity, parent: Parent): void {
  try {
    if (parent.stage === TitrationStage.Refill) { requireTitrationRefillSourceState(task, definition, parent); return; }
    const initial = initialTitrationProgress(definition, { action_id: parent.action_id, action_index: parent.action_index,
      node_id: parent.node_id, vision_session_id: parent.vision_session_id }, task.value.plan_revision);
    check(sameValue(parent, { ...initial, stage: parent.stage, node_index: parent.node_index,
      dependency_versions: parent.dependency_versions, transfer_progress: parent.transfer_progress }));
    TitrationInspectionContext.create({ task: { ...task, value: { ...task.value, progress: initial } }, device }, definition);
  } catch (error) { if (error instanceof TitrationInspectionError || error instanceof TransferPositionError) throw new TitrationIntakeError(Code.InvalidState); throw error; }
}
function currentParent(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, device: SimulationDeviceEntity) {
  const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && parent?.action === ActionType.Titrate && !parent.completed);
  check(parent.action_id === value.action_ids[value.action_index] && parent.action_index === value.action_index && parent.pending_unit_id === null);
  fixedParent(task, definition, device, parent); return { parent, action };
}
abstract class TargetEntry { abstract verify(input: TitrationTargetInput, definition: ValidatedTaskDefinition, parent: Parent): void; }
class ExistingTargetEntry extends TargetEntry {
  override verify(_input: TitrationTargetInput, _definition: ValidatedTaskDefinition, parent: Parent): void {
    check(parent.node_index === 1 && parent.transfer_progress === null && parent.dependency_versions.sources.length === 0);
  }
}
class CompletedIntakeEntry extends TargetEntry {
  override verify(input: TitrationTargetInput, definition: ValidatedTaskDefinition): void {
    try {
      const intake = TitrationIntakeLiftContext.createDone(input, definition);
      check(intake.preconditionFailure() === null && valveAt(input.device, DeviceResource.Z, 0), Code.PreconditionFailed);
    } catch (error) { if (error instanceof TransferPositionError) throw new TitrationIntakeError(Code.InvalidState); throw error; }
  }
}
class UnsupportedTargetEntry extends TargetEntry { override verify(): never { throw new TitrationIntakeError(Code.InvalidState); } }
const unsupported = new UnsupportedTargetEntry();
const entries: Readonly<Record<TitrationStage, TargetEntry>> = Object.freeze({
  [TitrationStage.Inspect]: unsupported, [TitrationStage.Source]: unsupported, [TitrationStage.Aspirate]: new CompletedIntakeEntry(),
  [TitrationStage.Target]: new ExistingTargetEntry(), [TitrationStage.Vision]: unsupported, [TitrationStage.Refill]: new CompletedIntakeEntry(),
  [TitrationStage.FinalReview]: unsupported, [TitrationStage.Residue]: unsupported, [TitrationStage.PostClean]: unsupported, [TitrationStage.Done]: unsupported,
});
function isTargetStage(stage: string): stage is TitrationStage { return Object.hasOwn(entries, stage); }
function readyDevice(device: SimulationDeviceEntity): void {
  const value = device.value;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): void {
  const pump = device.value.resources.SYRINGE, capability = device.value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(capability.knowledge === PhysicalKnowledge.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === PhysicalKnowledge.Known
    && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
}
function targetFor(definition: ValidatedTaskDefinition, tube_id: number): TargetPosition {
  try {
    const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id });
    check(target.location.kind === TransferLocationKind.Target, Code.PreconditionFailed); return immutableCopy({ ...target, location: target.location });
  } catch (error) { if (error instanceof TransferLocationError) throw new TitrationIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const value = task.value, date = new Date(now_ms); check(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
  check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= now_ms);
  return date.toISOString();
}
export class TitrationTargetContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent, readonly source: ValidatedTaskDefinition["snapshot"]["sources"][number], readonly target: TargetPosition,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { parent, action } = currentParent(copied.task, definition, copied.device);
    check(isTargetStage(parent.stage)); entries[parent.stage].verify({ ...copied, now_ms: input.now_ms }, definition, parent);
    const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
    check(source !== undefined, Code.PreconditionFailed); readyDevice(copied.device); readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === PhysicalKnowledge.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, captured = parent.dependency_versions;
    check(contents.source_id === source.source_id && contents.batch_id === source.batch_id
      && BigInt(contents.volume_nl.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)
      && wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) > 0n, Code.PreconditionFailed);
    check(sameValue(captured, intakeDependencyVersions(copied.device, captured.sources)) && captured.sources.length <= 1
      && captured.sources.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id), Code.PreconditionFailed);
    return new TitrationTargetContext(definition, copied.task, copied.device, parent, source, targetFor(definition, action.target_tube), input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() { return intakeDependencyVersions(this.device, this.parent.dependency_versions.sources); }
}
