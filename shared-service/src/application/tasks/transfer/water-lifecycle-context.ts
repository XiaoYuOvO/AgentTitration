import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { WaterStage } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { positionDependencyVersions } from "../../actions/transfer-position.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requireWaterLifecycle as check, nextWaterLifecycleVersion as next, WaterLifecycleErrorCode as Code } from "./water-lifecycle-types.js";
import type { WaterLifecycleInput } from "./water-lifecycle-types.js";

const validDevice = createValidator(SimulationDeviceEntitySchema), validId = createValidator(Uuid);
function actionProgressState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], actionProgress = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  return { actionProgress, action };
}
function sourceBudget(task: SimulationTaskEntity, actionProgress: ActiveWaterProgress, requested: bigint) {
  const snapshot = task.value.snapshot, calibration = snapshot.calibrations.SYRINGE;
  const source = findUnique(snapshot.sources, value => value.source_id === snapshot.bindings.valve_water);
  check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  check(actionProgress.total_steps === quantizeVolumeNl(requested, calibration).toString() && BigInt(actionProgress.delivered_steps) <= BigInt(actionProgress.total_steps));
  const budget = findUnique(task.value.budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === actionProgress.delivered_steps && budget.reserved_steps === "0");
  return { source, budget_index: task.value.budgets.indexOf(budget) };
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const value = device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === StateCertainty.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === StateCertainty.Known && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
  return pump.position.value;
}
export function initialWaterProgress(definition: ValidatedTaskDefinition, action_index: number, node_id: string): ActiveWaterProgress {
  check(definition instanceof ValidatedTaskDefinition && Number.isSafeInteger(action_index) && action_index >= 0);
  check(validId(node_id).valid, Code.InvalidIdentity);
  const action = definition.plan.move_list[action_index], action_id = definition.action_ids[action_index];
  check(action?.action === ActionType.Water && action_id !== undefined);
  return immutableCopy({ schema_version: 1, action: ActionType.Water, action_id, action_index, node_id, node_index: 0, pending_unit_id: null,
    stage: WaterStage.Inspect, completed: false, total_steps: quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE).toString(),
    delivered_steps: "0", batch_index: 0, batch_steps: "0", transfer_progress: null,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
}
export class WaterLifecycleContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly actionProgress: ActiveWaterProgress, readonly action: ReturnType<typeof actionProgressState>["action"], readonly source: ReturnType<typeof sourceBudget>["source"], readonly budget_index: number,
    readonly path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>, readonly position: number, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  nextBatchIndex(): number {
    const actionProgress = this.actionProgress;
    if (actionProgress.stage === WaterStage.Inspect) {
      check(actionProgress.transfer_progress === null && actionProgress.delivered_steps === "0" && actionProgress.batch_steps === "0" && actionProgress.batch_index === 0); return 0;
    }
    if (actionProgress.stage === WaterStage.Aspirate) { this.completedIntake(); return actionProgress.batch_index; }
    this.completedBatch(); return next(actionProgress.batch_index);
  }
  private completedIntake() {
    const actionProgress = this.actionProgress, transfer = actionProgress.transfer_progress, calibration = this.definition.snapshot.calibrations.SYRINGE, sources = actionProgress.dependency_versions.sources;
    check(transfer !== null && transfer.stage === TransferStage.Done && transfer.pending_unit_id === null
      && transfer.direction === TransferDirection.Aspirate && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === this.source.source_id);
    check(transfer.source_id === this.source.source_id && transfer.batch_id === this.source.batch_id && transfer.calibration_id === calibration.calibration_id
      && transfer.calibration_version === calibration.version && transfer.confirmed_steps === transfer.selected_steps && transfer.selected_steps === actionProgress.batch_steps
      && BigInt(transfer.selected_steps) > 0n && BigInt(transfer.selected_steps) <= BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps));
    check(sources.length === 1 && sources[0]?.source_id === this.source.source_id && sources[0].batch_id === this.source.batch_id
      && sources[0].source_version === this.source.version, Code.PreconditionFailed);
    check(sameValue(actionProgress.dependency_versions, intakeDependencyVersions(this.device, sources)), Code.PreconditionFailed);
  }
  completedBatch() {
    const transfer = this.actionProgress.transfer_progress, calibration = this.definition.snapshot.calibrations.SYRINGE;
    check(this.actionProgress.stage === WaterStage.Dispense && transfer !== null && transfer.stage === TransferStage.Done && transfer.pending_unit_id === null);
    check(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === this.action.target_tube);
    check(transfer.source_id === this.source.source_id && transfer.batch_id === this.source.batch_id && transfer.calibration_id === calibration.calibration_id
      && transfer.calibration_version === calibration.version && transfer.confirmed_steps === transfer.selected_steps && transfer.selected_steps === this.actionProgress.batch_steps
      && BigInt(transfer.selected_steps) > 0n && BigInt(this.actionProgress.delivered_steps) >= BigInt(transfer.selected_steps));
    check(sameValue(this.actionProgress.dependency_versions, positionDependencyVersions(this.device)), Code.PreconditionFailed);
    return { ...transfer, location: transfer.location };
  }
  static create(input: WaterLifecycleInput, fixed?: ValidatedTaskDefinition): WaterLifecycleContext {
    const capturedTask = ValidatedTaskDefinition.capture(input.task, fixed); check(capturedTask !== undefined);
    const { definition, task } = capturedTask; check(validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = { task, device: immutableCopy(input.device) }, { actionProgress, action } = actionProgressState(copied.task, definition);
    const selected = sourceBudget(copied.task, actionProgress, volumeMlToNl(action.volume_ml)), position = readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === StateCertainty.Known, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, numerator = BigInt(contents.volume_nl.numerator), denominator = BigInt(contents.volume_nl.denominator);
    check(numerator <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * denominator, Code.PreconditionFailed);
    check(numerator === 0n || (contents.source_id === selected.source.source_id && contents.batch_id === selected.source.batch_id), Code.PreconditionFailed);
    check(Number.isSafeInteger(input.now_ms)); const date = new Date(input.now_ms); check(Number.isFinite(date.getTime()));
    return new WaterLifecycleContext(definition, copied.task, copied.device, actionProgress, action, selected.source, selected.budget_index, path, position, input.now_ms, date.toISOString());
  }
}
