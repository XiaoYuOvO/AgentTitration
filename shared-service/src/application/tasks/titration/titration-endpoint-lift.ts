import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferDirection, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { RefillRequestPhase, TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { PositionMotionContext, TransferPositionDecisionKind } from "../../actions/position-motion.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { positionAdvanceDraft } from "../primitives/position-effect-draft.js";
import { settleControlledPosition } from "../core/controlled-position-settlement.js";
import { createPositionUnit, nextPositionVersion, positionIdentity, positionResources, positionTransition,
  requirePosition as check, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode as Code } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

function actionProgressFor(input: PositionTransitionInput) {
  const { status, progress, pause, inflight_unit, cancel_intent, action_index, plan_revision } = input.task.value;
  check(status === TaskStatus.Running && pause === null && inflight_unit === null && !cancel_intent);
  check(progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean);
  check(progress.node_id === input.parent_node_id && progress.action_index === action_index && progress.plan_revision === plan_revision);
  check(progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.endpoint.plan_revision === plan_revision
    && progress.endpoint.vision_session_id === progress.vision_session_id);
  check(progress.dose_epoch === null && progress.active_segment === null && progress.pending_unit_id === null && progress.reserved_steps === "0");
  const transfer = progress.transfer_progress;
  check(progress.clean_progress === null && transfer?.pending_unit_id === null);
  check(progress.refill_request?.phase === RefillRequestPhase.Cancelled || (transfer.stage === TransferStage.Done && transfer.direction === TransferDirection.Dispense));
  return { actionProgress: progress, transfer };
}
function liftContext(input: PositionTransitionInput, cleanNodeId: string) {
  const captured = immutableCopy(input);
  const { task, device } = captured, { actionProgress, transfer } = actionProgressFor(captured);
  const definition = ValidatedTaskDefinition.create(task);
  check(definition !== undefined);
  const path = device.value.liquid_path, pump = device.value.resources.SYRINGE;
  check(path.knowledge === StateCertainty.Known && path.syringe_contents.value.volume_nl.numerator === "0"
    && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value, Code.PreconditionFailed);
  const dependencies = intakeDependencyVersions(device, actionProgress.dependency_versions.sources);
  check(sameValue(dependencies, actionProgress.dependency_versions) && input.now_ms >= Date.parse(task.value.updated_at), Code.PreconditionFailed);
  const decision = PositionMotionContext.create(definition, { device, stage: TransferStage.Lift, request: null, expected_dependencies: null }).decide();
  const action = definition.plan.move_list[actionProgress.action_index]; check(action?.action === ActionType.Titrate);
  const count = action.post_clean_count;
  const clean_progress = count > 0 ? { strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: count,
    waste_id: definition.snapshot.actions.post_clean.waste_id, node_id: cleanNodeId, deadline_at: null, pending_unit_id: null } as const : null;
  const progress: ActiveTitrationProgress = { ...actionProgress, clean_progress, transfer_progress: null, node_index: nextPositionVersion(actionProgress.node_index) };
  return { task, device, actionProgress, transfer, progress, decision, dependencies };
}
export class TitrationEndpointLiftReservation {
  private constructor(private readonly before: ReturnType<typeof liftContext>, readonly unit: PositionUnit<ActiveTitrationProgress>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput): TitrationEndpointLiftReservation {
    const context = liftContext(input, positionIdentity(input.execution_identity).operation_id), { decision, actionProgress, transfer, task, device } = context;
    check(decision.kind === ExecutionUnitKind.Device && decision.command.operation === NativeOperation.MoveZ, Code.PreconditionFailed);
    const unit = createPositionUnit(task, context.progress, actionProgress.node_id, decision.command, context.dependencies, positionIdentity(input.execution_identity));
    const pending = { ...actionProgress, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new TitrationEndpointLiftReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, context,
      updatedPositionTask(task, pending, unit, input.now_ms), reservePositionDevice(device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const baseline = { device: this.before.device, dependencies: (device: PositionTransitionInput["device"]) => {
      check(isAxisAtPosition(device, DeviceResource.Z, 0), Code.InvalidFact);
      return intakeDependencyVersions(device, this.before.dependencies.sources);
    } };
    return settleControlledPosition(this, baseline, current, binding, saved, commit_id);
  }
}
export function prepareTitrationEndpointLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation) {
  const context = liftContext(input, commit_id);
  check(context.decision.kind === TransferPositionDecisionKind.Advance, Code.PreconditionFailed);
  return positionAdvanceDraft(input, context.progress, commit_id, correlation);
}
