import { ActionDecisionKind, createNonVisualDecisionValidator } from "../../../../contracts/src/action-decision.js";
import type { DoneDecision, NonVisualDecision, PauseDecision } from "../../../../contracts/src/action-decision.js";
import { UvStage } from "../../../../contracts/src/action-progress.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { sameValue } from "../../domain/collections.js";
import type { ActionContext } from "./action-command.js";
import { UvActionError, UvActionErrorCode } from "./uv-context.js";

const validateDecision = createNonVisualDecisionValidator();
function check(condition: boolean): asserts condition { if (!condition) throw new UvActionError(UvActionErrorCode.InvalidProgress); }
function decisionIdentity(input: UvProgress, context: ActionContext, decision: NonVisualDecision) {
  const next = decision.next_progress, execution = context.execution_identity;
  check(execution !== undefined && next.action === ActionType.Uv && next.action_id === input.action_id
    && next.action_index === input.action_index && next.node_id === input.node_id && next.pending_unit_id === null
    && next.total_steps === input.total_steps);
  return { next, execution };
}
function checkPause(input: UvProgress, next: UvProgress, execution: NonNullable<ActionContext["execution_identity"]>, decision: PauseDecision): void {
  check(sameValue(next, input) && decision.pause.action_id === input.action_id && decision.pause.pause_id === execution.pause_id);
}
function checkDevice(input: UvProgress, next: UvProgress, context: ActionContext,
  execution: NonNullable<ActionContext["execution_identity"]>, decision: Extract<NonVisualDecision, { kind: ExecutionUnitKind.Device }>): void {
  check(input.stage === UvStage.Inspect && next.stage === UvStage.Pump && next.confirmed_steps === input.total_steps
    && decision.unit_id === execution.unit_id && decision.operation_id === execution.operation_id && decision.node_id === input.node_id
    && decision.plan_revision === context.task.value.plan_revision && sameValue(next.dependency_versions, decision.dependency_versions)
    && decision.command.operation === NativeOperation.PumpMove && decision.command.params.pump === DeviceResource.Uv);
}
function checkCompletion(input: UvProgress, next: UvProgress, context: ActionContext, decision: DoneDecision): void {
  check(input.stage === UvStage.Pump && next.stage === UvStage.Done
    && next.confirmed_steps === input.confirmed_steps && sameValue(next.dependency_versions, input.dependency_versions)
    && Date.parse(decision.result.completed_at) === context.now_ms);
}
export function validateUvActionDecision(input: UvProgress, context: ActionContext, output: unknown): NonVisualDecision {
  const checked = validateDecision(output);
  check(checked.valid);
  const decision = checked.value, { next, execution } = decisionIdentity(input, context, decision);
  if (decision.kind === ActionDecisionKind.Pause) {
    checkPause(input, next, execution, decision);
    return decision;
  }
  check(next.node_index === input.node_index + 1);
  if (decision.kind === ExecutionUnitKind.Device) {
    checkDevice(input, next, context, execution, decision);
    return decision;
  }
  check(decision.kind === ActionDecisionKind.Done);
  checkCompletion(input, next, context, decision);
  return decision;
}
