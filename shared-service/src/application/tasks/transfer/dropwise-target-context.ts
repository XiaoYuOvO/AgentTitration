import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AxisDirection } from "../../../../../contracts/src/simulation-snapshot.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import { dropwisePortionMatches, dropwisePreparationDeadlineMatches } from "../../../domain/dropwise-portion.js";
import { wholeStepsIn } from "../../../domain/intake-volume.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ResolvedTransferPosition } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseIntakeLiftContext } from "../../actions/dropwise-intake-lift.js";
import type { DropwiseSourceInput } from "../../actions/dropwise-source-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

export type DropwiseTargetInput = DropwiseSourceInput & Readonly<{ now_ms: number }>;
type TargetPosition = ResolvedTransferPosition & Readonly<{ location: Extract<ResolvedTransferPosition["location"], { kind: TransferLocationKind.Target }> }>;
const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null && actionProgress.clean_progress === null && dropwisePreparationDeadlineMatches(actionProgress));
  const requested = volumeMlToNl(action.volume_ml), calibration = definition.snapshot.calibrations.SYRINGE;
  check(dropwisePortionMatches(actionProgress, quantizeVolumeNl(requested, calibration), definition.snapshot.actions.dropwise_portions));
  const budget = findUnique(value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budget.used_steps === actionProgress.delivered_steps && value.budgets.every(entry => entry.reserved_steps === "0"));
  return { actionProgress, action, budget, budget_index: value.budgets.indexOf(budget) };
}
abstract class TargetEntry { abstract verify(input: DropwiseTargetInput, definition: ValidatedTaskDefinition, actionProgress: ActiveDropwiseProgress): void; }
class ExistingTargetEntry extends TargetEntry {
  override verify(_input: DropwiseTargetInput, _definition: ValidatedTaskDefinition, actionProgress: ActiveDropwiseProgress): void { check(actionProgress.transfer_progress === null); }
}
class CompletedIntakeEntry extends TargetEntry {
  override verify(input: DropwiseTargetInput, definition: ValidatedTaskDefinition): void {
    try {
      const intake = DropwiseIntakeLiftContext.createDone(input, definition);
      check(intake.preconditionFailure() === null && isAxisAtPosition(input.device, DeviceResource.Z, 0), Code.PreconditionFailed);
    } catch (error) { if (error instanceof TransferPositionError) throw new DropwiseIntakeError(Code.InvalidState); throw error; }
  }
}
class UnsupportedTargetEntry extends TargetEntry { override verify(): never { throw new DropwiseIntakeError(Code.InvalidState); } }
const unsupported = new UnsupportedTargetEntry();
const entries: Readonly<Record<DropwiseStage, TargetEntry>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: unsupported, [DropwiseStage.Aspirate]: new CompletedIntakeEntry(), [DropwiseStage.Target]: new ExistingTargetEntry(),
  [DropwiseStage.Dispense]: unsupported, [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: unsupported, [DropwiseStage.Done]: unsupported,
});
function isTargetStage(stage: string): stage is DropwiseStage { return Object.hasOwn(entries, stage); }
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const value = device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed); return pump.position.value;
}
function targetFor(definition: ValidatedTaskDefinition, tube_id: number): TargetPosition {
  try {
    const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id });
    check(target.location.kind === TransferLocationKind.Target, Code.PreconditionFailed); return immutableCopy({ ...target, location: target.location });
  } catch (error) { if (error instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw error; }
}
function timestamp(task: SimulationTaskEntity, now_ms: number): string {
  const value = task.value, date = new Date(now_ms); check(Number.isSafeInteger(now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
  check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= now_ms);
  return date.toISOString();
}
export class DropwiseTargetContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveDropwiseProgress, readonly source: ValidatedTaskDefinition["snapshot"]["sources"][number], readonly target: TargetPosition,
    readonly budget_index: number, readonly selected_steps: bigint, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseTargetInput, fixed?: ValidatedTaskDefinition): DropwiseTargetContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = currentActionProgress(copied.task, definition), { actionProgress, action, budget } = state;
    check(isTargetStage(actionProgress.stage)); entries[actionProgress.stage].verify({ ...copied, now_ms: input.now_ms }, definition, actionProgress);
    const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
    check(source !== undefined, Code.PreconditionFailed); const position = readyPump(copied.device, definition), path = copied.device.value.liquid_path;
    check(path.knowledge === StateCertainty.Known && path.valve.valve_version !== null, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, captured = actionProgress.dependency_versions;
    check(contents.source_id === source.source_id && contents.batch_id === source.batch_id
      && BigInt(contents.volume_nl.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.volume_nl.denominator), Code.PreconditionFailed);
    check(sameValue(captured, intakeDependencyVersions(copied.device, captured.sources)) && captured.sources.length <= 1
      && captured.sources.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id && entry.source_version === source.version && entry.inventory_id === source.source_id), Code.PreconditionFailed);
    const calibration = definition.snapshot.calibrations.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
    const stroke = profile.direction === AxisDirection.Positive ? BigInt(position) - BigInt(profile.min_position) : BigInt(profile.max_position) - BigInt(position);
    const selected = [BigInt(actionProgress.portion_steps) - BigInt(actionProgress.portion_delivered_steps), BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps),
      wholeStepsIn(contents.volume_nl, nominalVolumeNl(1n, calibration)), remainingBudgetSteps(BigInt(budget.budget_nl), BigInt(budget.used_steps), 0n, calibration),
      BigInt(profile.max_delta), stroke, profile.direction === AxisDirection.Positive ? 2147483648n : 2147483647n].reduce((left, right) => left < right ? left : right);
    check(selected > 0n, Code.PreconditionFailed);
    return new DropwiseTargetContext(definition, copied.task, copied.device, actionProgress, source, targetFor(definition, action.target_tube), state.budget_index, selected, input.now_ms, timestamp(task, input.now_ms));
  }
  dependencies() { return intakeDependencyVersions(this.device, this.actionProgress.dependency_versions.sources); }
}
