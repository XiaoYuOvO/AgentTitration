import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { WaterStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { DependencyVersions, TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { nextTransferPosition, nextTransferSafetyLift, positionDependencyVersions } from "../../actions/transfer-position.js";
import type { TransferPositionDecision } from "../../actions/transfer-position.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { WaterLifecycleContext } from "./water-lifecycle-context.js";
import { WaterLifecycleError, WaterLifecycleErrorCode } from "./water-lifecycle-types.js";

import { WaterPositionError, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
export { WaterPositionError, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
type PositionState = Readonly<{ actionProgress: ActiveWaterProgress; transfer: TransferProgress }>;
type PositionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
function check(condition: boolean, code = WaterPositionErrorCode.InvalidState): asserts condition { if (!condition) throw new WaterPositionError(code); }
abstract class WaterPositionHandler {
  abstract validate(state: PositionState, definition: ValidatedTaskDefinition): void;
  abstract next(input: PositionInput, definition: ValidatedTaskDefinition, state: PositionState): TransferPositionDecision;
  abstract dependencies(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions;
}
class DispensePositionHandler extends WaterPositionHandler {
  override validate({ actionProgress, transfer }: PositionState, definition: ValidatedTaskDefinition): void {
    const action = definition.plan.move_list[actionProgress.action_index];
    check(action?.action === ActionType.Water && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube);
    check((actionProgress.stage === WaterStage.Target && [TransferStage.Lift, TransferStage.Move, TransferStage.Lower].includes(transfer.stage))
      || (actionProgress.stage === WaterStage.Dispense && transfer.stage === TransferStage.PostLift && transfer.confirmed_steps === transfer.selected_steps));
  }
  override next(input: PositionInput, definition: ValidatedTaskDefinition, { actionProgress, transfer }: PositionState): TransferPositionDecision {
    check(transfer.location.kind === TransferLocationKind.Target);
    const dependencies = actionProgress.dependency_versions;
    if (dependencies.device_state_version === null) check(sameValue(dependencies, { device_state_version: null,
      resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] }));
    return nextTransferPosition(definition, { device: input.device, progress: transfer, request: transfer.location,
      expected_dependencies: dependencies.device_state_version === null ? null : dependencies });
  }
  override dependencies(device: SimulationDeviceEntity): DependencyVersions { return positionDependencyVersions(device); }
}
class IntakePositionHandler extends WaterPositionHandler {
  override validate({ actionProgress, transfer }: PositionState, definition: ValidatedTaskDefinition): void {
    check(actionProgress.stage === WaterStage.Source && transfer.stage === TransferStage.Lift && transfer.location.kind === TransferLocationKind.Source
      && transfer.location.source_id === transfer.source_id);
    check(transfer.confirmed_steps === "0" && transfer.selected_steps === actionProgress.batch_steps && BigInt(transfer.selected_steps) > 0n
      && BigInt(transfer.selected_steps) <= BigInt(actionProgress.total_steps) - BigInt(actionProgress.delivered_steps));
    const sources = actionProgress.dependency_versions.sources, source = definition.snapshot.sources.find(value => value.source_id === transfer.source_id);
    check(sources.length === 1 && source !== undefined && sources[0]?.source_id === source.source_id
      && sources[0].batch_id === source.batch_id && sources[0].source_version === source.version);
  }
  override next(input: PositionInput, definition: ValidatedTaskDefinition, { actionProgress, transfer }: PositionState): TransferPositionDecision {
    try { WaterLifecycleContext.create(input, definition); }
    catch (cause) {
      if (!(cause instanceof WaterLifecycleError)) throw cause;
      throw new WaterPositionError(lifecycleErrors[cause.code], { cause });
    }
    const dependencies = this.dependencies(input.device, actionProgress);
    check(sameValue(actionProgress.dependency_versions, dependencies), WaterPositionErrorCode.PreconditionFailed);
    const decision = nextTransferSafetyLift(definition, { device: input.device, progress: transfer, expected_dependencies: positionDependencyVersions(input.device) });
    return decision.kind === ActionDecisionKind.Pause ? decision : immutableCopy({ ...decision, dependency_versions: dependencies });
  }
  override dependencies(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions {
    check(device.value.resources.SYRINGE.resource_version !== null, WaterPositionErrorCode.PreconditionFailed);
    return intakeDependencyVersions(device, actionProgress.dependency_versions.sources);
  }
}
const lifecycleErrors: Readonly<Record<WaterLifecycleErrorCode, WaterPositionErrorCode>> = Object.freeze({
  [WaterLifecycleErrorCode.InvalidState]: WaterPositionErrorCode.InvalidState, [WaterLifecycleErrorCode.InvalidIdentity]: WaterPositionErrorCode.InvalidIdentity,
  [WaterLifecycleErrorCode.PreconditionFailed]: WaterPositionErrorCode.PreconditionFailed,
});
const handlers: Readonly<Record<TransferDirection, WaterPositionHandler>> = Object.freeze({
  [TransferDirection.Aspirate]: new IntakePositionHandler(), [TransferDirection.Dispense]: new DispensePositionHandler(),
});
export function waterPositionProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition): PositionState {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && value.inflight_unit === null && !value.cancel_intent);
  check(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  const transfer = actionProgress.transfer_progress; check(transfer !== null && transfer.pending_unit_id === null);
  const sources = definition.snapshot.sources.filter(source => source.source_id === definition.snapshot.bindings.valve_water), source = sources[0];
  const calibration = definition.snapshot.calibrations.SYRINGE;
  check(sources.length === 1 && source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  check(transfer.source_id === source.source_id && transfer.batch_id === source.batch_id
    && transfer.calibration_id === calibration.calibration_id && transfer.calibration_version === calibration.version);
  const state = { actionProgress, transfer }; handlers[transfer.direction].validate(state, definition); return state;
}
export function waterPositionDecision(input: PositionInput, definition: ValidatedTaskDefinition) {
  const state = waterPositionProgress(input.task, definition);
  return { ...state, decision: handlers[state.transfer.direction].next(input, definition, state) };
}
export function waterPositionDependencies(device: SimulationDeviceEntity, actionProgress: ActiveWaterProgress): DependencyVersions {
  const transfer = actionProgress.transfer_progress; check(transfer !== null); return handlers[transfer.direction].dependencies(device, actionProgress);
}
