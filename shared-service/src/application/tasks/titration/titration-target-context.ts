import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { wholeStepsIn } from "../../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationIntakeLiftContext } from "../../actions/titration-intake-lift.js";
import { initialTitrationProgress, requireInitialTitrationBudget, TitrationInspectionError } from "../../actions/titration-inspection-context.js";
import type { TitrationSourceInput } from "../../actions/titration-source-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { requireTitrationRefillSourceState } from "../../actions/titration-refill-source-state.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { TitrationIntakeError, TitrationIntakeErrorCode as Code, requireTitrationIntake as check } from "./titration-intake-context.js";

export type TitrationTargetInput = TitrationSourceInput & Readonly<{ now_ms: number }>;
type TargetPosition = ResolvedTransferPosition & Readonly<{ location: Extract<ResolvedTransferPosition["location"], { kind: TransferLocationKind.Target }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function fixedActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
  try {
    if (actionProgress.stage === TitrationStage.Refill) { requireTitrationRefillSourceState(task, definition, actionProgress); return; }
    const initial = initialTitrationProgress(definition, { action_id: actionProgress.action_id, action_index: actionProgress.action_index,
      node_id: actionProgress.node_id, vision_session_id: actionProgress.vision_session_id }, task.value.plan_revision);
    check(sameValue(actionProgress, { ...initial, stage: actionProgress.stage, node_index: actionProgress.node_index,
      dependency_versions: actionProgress.dependency_versions, transfer_progress: actionProgress.transfer_progress }));
    requireInitialTitrationBudget(task, definition, actionProgress);
  } catch (error) { if (error instanceof TitrationInspectionError || error instanceof TransferPositionError) throw new TitrationIntakeError(Code.InvalidState); throw error; }
}
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
  fixedActionProgress(task, definition, actionProgress); return { actionProgress, action };
}
abstract class TargetEntry { abstract verify(input: TitrationTargetInput, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void; }
class ExistingTargetEntry extends TargetEntry {
  override verify(_input: TitrationTargetInput, _definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): void {
    check(actionProgress.node_index === 1 && actionProgress.transfer_progress === null && actionProgress.dependency_versions.sources.length === 0);
  }
}
class CompletedIntakeEntry extends TargetEntry {
  override verify(input: TitrationTargetInput, definition: ValidatedTaskDefinition): void {
    try {
      const intake = TitrationIntakeLiftContext.createDone(input, definition);
      check(intake.preconditionFailure() === null && isAxisAtPosition(input.device, DeviceResource.Z, 0), Code.PreconditionFailed);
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
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): void {
  const pump = device.value.resources.SYRINGE, capability = device.value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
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
    readonly actionProgress: ActiveTitrationProgress, readonly source: ValidatedTaskDefinition["snapshot"]["sources"][number], readonly target: TargetPosition,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, { actionProgress, action } = currentActionProgress(copied.task, definition);
    check(isTargetStage(actionProgress.stage)); entries[actionProgress.stage].verify({ ...copied, now_ms: input.now_ms }, definition, actionProgress);
    const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
    check(source !== undefined, Code.PreconditionFailed); readyDevice(copied.device); readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === StateCertainty.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, captured = actionProgress.dependency_versions;
    check(contents.source_id === source.source_id && contents.batch_id === source.batch_id
      && BigInt(contents.volume_nl.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator)
      && wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) > 0n, Code.PreconditionFailed);
    check(sameValue(captured, intakeDependencyVersions(copied.device, captured.sources)) && captured.sources.length <= 1
      && captured.sources.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id), Code.PreconditionFailed);
    return new TitrationTargetContext(definition, copied.task, copied.device, actionProgress, source, targetFor(definition, action.target_tube), input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() { return intakeDependencyVersions(this.device, this.actionProgress.dependency_versions.sources); }
}
