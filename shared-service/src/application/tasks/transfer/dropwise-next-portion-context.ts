import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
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
import { dropwisePortionMatches, dropwisePreparationDeadlineMatches } from "../../../domain/dropwise-portion.js";
import { wholeStepsIn } from "../../../domain/intake-volume.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import type { DropwiseBatchInput } from "./dropwise-batch-context.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

const validDevice = createValidator(SimulationDeviceEntitySchema);
function currentActionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Dropwise && actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.stage === DropwiseStage.Interval);
  check(actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null
    && actionProgress.transfer_progress === null && actionProgress.clean_progress === null && actionProgress.portion_index > 0 && actionProgress.portion_delivered_steps === "0");
  validatePortionAndBudget(task, definition, actionProgress, volumeMlToNl(action.volume_ml));
  return { actionProgress, action };
}
function validatePortionAndBudget(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, actionProgress: ActiveDropwiseProgress, requested: bigint): void {
  const calibration = definition.snapshot.calibrations.SYRINGE;
  check(dropwisePortionMatches(actionProgress, quantizeVolumeNl(requested, calibration), definition.snapshot.actions.dropwise_portions) && dropwisePreparationDeadlineMatches(actionProgress));
  const budget = findUnique(task.value.budgets, entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && task.value.budgets.every(entry => entry.reserved_steps === "0"));
}
function readyDevice(definition: ValidatedTaskDefinition, device: SimulationDeviceEntity) {
  const value = device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE, path = value.liquid_path;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(path.knowledge === StateCertainty.Known && pump.resource_version !== null && pump.reference.knowledge === StateCertainty.Known
    && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
  return path;
}
function stageFor(definition: ValidatedTaskDefinition, device: SimulationDeviceEntity, { actionProgress, action }: ReturnType<typeof currentActionProgress>): DropwiseStage.Source | DropwiseStage.Target {
  const path = readyDevice(definition, device);
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  check(source?.kind === SourceContainerKind.Grid, Code.PreconditionFailed);
  const captured = actionProgress.dependency_versions.sources;
  check(captured.length <= 1 && captured.every(entry => entry.source_id === source.source_id && entry.batch_id === source.batch_id
    && entry.source_version === source.version && entry.inventory_id === source.source_id));
  check(sameValue(actionProgress.dependency_versions, intakeDependencyVersions(device, captured)), Code.PreconditionFailed);
  let target;
  try { target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube });
    definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z }); }
  catch (cause) { if (cause instanceof TransferLocationError) throw new DropwiseIntakeError(Code.PreconditionFailed); throw cause; }
  check(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(device, DeviceResource.Z, 0), Code.PreconditionFailed);
  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  check(BigInt(volume.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)
    && (BigInt(volume.numerator) === 0n || (contents.source_id === source.source_id && contents.batch_id === source.batch_id)), Code.PreconditionFailed);
  return wholeStepsIn(volume, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) > 0n ? DropwiseStage.Target : DropwiseStage.Source;
}
export class DropwiseNextPortionContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity, readonly progress: ActiveDropwiseProgress,
    readonly stage: DropwiseStage.Source | DropwiseStage.Target, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseBatchInput, fixed?: ValidatedTaskDefinition): DropwiseNextPortionContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, state = currentActionProgress(copied.task, definition), stage = stageFor(definition, copied.device, state), value = copied.task.value, date = new Date(input.now_ms);
    check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
    check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= input.now_ms);
    return new DropwiseNextPortionContext(definition, copied.task, copied.device, state.actionProgress, stage, input.now_ms, date.toISOString());
  }
  dependencies() { return intakeDependencyVersions(this.device, this.progress.dependency_versions.sources); }
}
