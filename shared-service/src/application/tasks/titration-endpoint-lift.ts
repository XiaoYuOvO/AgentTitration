import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import type { TitrationProgress } from "../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { TitrationConclusion } from "../../../../contracts/src/titration-progress.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { PositionMotionContext, TransferPositionDecisionKind } from "../actions/position-motion.js";
import { valveAt } from "../actions/valve-context-support.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import { positionAdvanceDraft } from "./position-effect-draft.js";
import { createPositionUnit, nextPositionVersion, positionIdentity, positionResources, positionTransition, projectPositionDevice,
  requirePosition as check, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode as Code } from "./position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "./position-transition-support.js";

type Parent = Extract<TitrationProgress, { completed: false }>;
function parentFor(input: PositionTransitionInput) {
  const { status, progress, pause, inflight_unit, cancel_intent, action_index, plan_revision } = input.task.value;
  check(status === TaskStatus.Running && pause === null && inflight_unit === null && !cancel_intent);
  check(progress?.action === ActionType.Titrate && !progress.completed && progress.stage === TitrationStage.PostClean);
  check(progress.node_id === input.parent_node_id && progress.action_index === action_index && progress.plan_revision === plan_revision);
  check(progress.endpoint?.conclusion === TitrationConclusion.Completed && progress.endpoint.plan_revision === plan_revision
    && progress.endpoint.vision_session_id === progress.vision_session_id);
  check(progress.dose_epoch === null && progress.active_segment === null && progress.pending_unit_id === null && progress.reserved_steps === "0");
  check(progress.clean_progress === null && progress.transfer_progress?.stage === TransferStage.Done
    && progress.transfer_progress.direction === TransferDirection.Dispense && progress.transfer_progress.pending_unit_id === null);
  return { parent: progress, transfer: progress.transfer_progress };
}
function liftContext(input: PositionTransitionInput) {
  const captured = immutableCopy(input);
  const { task, device } = captured, { parent, transfer } = parentFor(captured);
  const definition = ValidatedTaskDefinition.create(task);
  check(definition !== undefined);
  const path = device.value.liquid_path, pump = device.value.resources.SYRINGE;
  check(path.knowledge === PhysicalKnowledge.Known && path.syringe_contents.value.volume_nl.numerator === "0"
    && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, Code.PreconditionFailed);
  const dependencies = intakeDependencyVersions(device, parent.dependency_versions.sources);
  check(sameValue(dependencies, parent.dependency_versions) && input.now_ms >= Date.parse(task.value.updated_at), Code.PreconditionFailed);
  const decision = PositionMotionContext.create(definition, { device, stage: TransferStage.Lift, request: null, expected_dependencies: null }).decide();
  const progress: Parent = { ...parent, transfer_progress: null, node_index: nextPositionVersion(parent.node_index) };
  return { task, device, parent, transfer, progress, decision, dependencies };
}
export class TitrationEndpointLiftReservation {
  private constructor(private readonly before: ReturnType<typeof liftContext>, readonly unit: PositionUnit<Parent>, readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput): TitrationEndpointLiftReservation {
    const context = liftContext(input), { decision, parent, transfer, task, device } = context;
    check(decision.kind === ExecutionUnitKind.Device && decision.command.operation === NativeOperation.MoveZ, Code.PreconditionFailed);
    const unit = createPositionUnit(task, context.progress, parent.node_id, decision.command, context.dependencies, positionIdentity(input.execution_identity));
    const pending = { ...parent, pending_unit_id: unit.unit_id, transfer_progress: { ...transfer, pending_unit_id: unit.unit_id } };
    return new TitrationEndpointLiftReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, context,
      updatedPositionTask(task, pending, unit, input.now_ms), reservePositionDevice(device, unit.command), []));
  }
  settle(current: PositionTransitionInput, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const [taskChange, deviceChange] = this.reservation.changes;
    check(sameValue(current.task, taskChange.replacement) && sameValue(current.device, deviceChange.replacement));
    const device = projectPositionDevice(this.before.device, current.device, this.unit, binding, saved, commit_id);
    check(valveAt(device, DeviceResource.Z, 0), Code.InvalidFact);
    const progress = { ...this.unit.next_progress, dependency_versions: intakeDependencyVersions(device, this.before.dependencies.sources) };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current,
      updatedPositionTask(current.task, progress, null, current.now_ms), device, [saved.fact.event_id]);
  }
}
export function prepareTitrationEndpointLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation) {
  const context = liftContext(input);
  check(context.decision.kind === TransferPositionDecisionKind.Advance, Code.PreconditionFailed);
  return positionAdvanceDraft(input, context.progress, commit_id, correlation);
}
