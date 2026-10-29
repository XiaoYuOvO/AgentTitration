import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { UvActionContext, UvInspectContext } from "../actions/uv-context.js";
import type { NonVisualDecision } from "../../../../contracts/src/action-decision.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import { singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ExactRational } from "../../domain/numeric.js";
import type { ActionContext, ActionIdentity } from "../actions/action-command.js";
import { UvAction, UvActionError, UvActionErrorCode } from "../actions/uv-action.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";
import type { UvEffectTransition } from "./uv-task-types.js";
import { validateUvActionDecision } from "../actions/validated-uv-decision.js";

function ensure(condition: boolean, code: UvTransitionError["code"] = UvTransitionErrorCode.InvalidState): asserts condition {
  if (!condition) throw new UvTransitionError(code);
}
export function nextUvVersion(value: number): number {
  ensure(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER);
  return value + 1;
}
export function adjustUvVolume(current: NonNegativeRationalValue, amount: ExactRational, sign: 1 | -1): NonNegativeRationalValue {
  const currentDenominator = BigInt(current.denominator), amountDenominator = BigInt(amount.denominator);
  const numerator = BigInt(current.numerator) * amountDenominator + BigInt(sign) * BigInt(amount.numerator) * currentDenominator;
  const denominator = currentDenominator * amountDenominator;
  ensure(numerator >= 0n && currentDenominator > 0n && amountDenominator > 0n);
  let divisor = numerator, remainder = denominator;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];
  return { numerator: (numerator / divisor).toString(), denominator: (denominator / divisor).toString() };
}

export function reserveUvTask(context: ActionContext, identity: ActionIdentity<ActionType.Uv>, definition?: ValidatedTaskDefinition): UvEffectTransition {
  const fixed = definition ?? ValidatedTaskDefinition.create(context.task);
  ensure(fixed !== undefined);
  const current = fixed.current(context.task);
  ensure(current !== undefined);
  const copied = structuredClone({ ...context, task: current }), task = copied.task, device = copied.device, value = task.value;
  const action = value.plan.move_list[0], execution = copied.execution_identity, validId = createValidator(Uuid);
  ensure(execution !== undefined && [execution.unit_id, execution.operation_id, execution.pause_id, identity.action_id, identity.node_id]
    .every((id) => validId(id).valid), UvTransitionErrorCode.InvalidIdentity);
  ensure(identity.action_index === 0 && value.action_ids.length === 1 && identity.action_id === value.action_ids[0]
    && task.entity_id === value.task_id && device.entity_id === device.value.device_id, UvTransitionErrorCode.InvalidIdentity);
  ensure(value.status === TaskStatus.Accepted && value.plan.move_list.length === 1 && action?.action === ActionType.Uv && value.action_index === 0
    && value.progress === null && value.inflight_unit === null && value.pause === null && !value.cancel_intent
    && value.started_at === null && value.finished_at === null && value.budgets.length === 1);
  const now = new Date(copied.now_ms).toISOString();
  const running: ActionContext = { ...copied, task: { ...task, value: { ...value, status: TaskStatus.Running, started_at: now } } };
  const command = new UvAction();
  let progress: UvProgress, decision: NonVisualDecision, inspect: UvInspectContext;
  try {
    progress = command.initialProgress(action, identity, running);
    const stage = UvInspectContext.create(UvActionContext.create(action, progress, running, fixed));
    if (!(stage instanceof UvInspectContext)) throw new UvTransitionError(UvTransitionErrorCode.PreconditionFailed, stage.pause);
    inspect = stage;
    decision = validateUvActionDecision(progress, running, command.nextInspect(inspect));
  } catch (error) {
    if (error instanceof UvActionError) throw new UvTransitionError(error.code === UvActionErrorCode.InvalidFact ? UvTransitionErrorCode.InvalidFact : UvTransitionErrorCode.InvalidState);
    throw error;
  }
  if (decision.kind === ActionDecisionKind.Pause) throw new UvTransitionError(UvTransitionErrorCode.PreconditionFailed, decision.pause);
  ensure(decision.kind === ExecutionUnitKind.Device);
  const { source } = inspect.sourceBudget, inventory = inspect.inventory;
  ensure(source.kind === SourceContainerKind.Fixed, UvTransitionErrorCode.PreconditionFailed);
  const steps = BigInt(progress.total_steps), amount = nominalVolumeNl(steps, value.snapshot.calibrations.UV);
  const reserved = adjustUvVolume(inventory.value.reserved, amount, 1);
  adjustUvVolume(inventory.value.remaining, reserved, -1);
  const deviceVersion = nextUvVersion(device.value.device_state_version), uv = device.value.resources.UV;
  const unknown = { knowledge: PhysicalKnowledge.Unknown as const, value: null, basis: null, evidence_ids: [],
    device_state_version: deviceVersion, unknown_reason: PhysicalUnknownReason.OperationUnknown };
  const position = uv.position.knowledge === PhysicalKnowledge.Known ? { ...unknown, candidate: {
    value: uv.position.value, basis: uv.position.basis, evidence_ids: uv.position.evidence_ids, device_state_version: uv.position.device_state_version,
  } } : uv.position;
  const boardPosition = uv.board_position.knowledge === PhysicalKnowledge.Known ? { ...unknown, candidate: {
    value: uv.board_position.value, basis: uv.board_position.basis, evidence_ids: uv.board_position.evidence_ids, device_state_version: uv.board_position.device_state_version,
  } } : uv.board_position;
  const stopped = uv.stopped.knowledge === PhysicalKnowledge.Known ? { ...unknown, candidate: {
    value: uv.stopped.value, basis: uv.stopped.basis, evidence_ids: uv.stopped.evidence_ids, device_state_version: uv.stopped.device_state_version,
  } } : uv.stopped;
  return { phase: EffectCommitPhase.Reserve, input_event_ids: [], settlement_keys: [singleMemberSettlementKey(execution.operation_id, EffectCommitPhase.Reserve)], action_result: null,
    changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version,
        replacement: { ...task, version: nextUvVersion(task.version), value: { ...value, status: TaskStatus.Running, started_at: now, updated_at: now,
          task_version: nextUvVersion(value.task_version), progress_seq: nextUvVersion(value.progress_seq),
          progress: { ...progress, pending_unit_id: decision.unit_id, dependency_versions: decision.dependency_versions }, inflight_unit: decision,
          budgets: value.budgets.map((budget) => ({ ...budget, reserved_steps: steps.toString() })),
        } } },
      { entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version,
        replacement: { ...device, version: nextUvVersion(device.version), value: { ...device.value, device_state_version: deviceVersion,
          resources: { ...device.value.resources, UV: { ...uv, position, board_position: boardPosition, stopped } },
        } } },
      { entity_kind: EntityKind.Inventory, entity_id: inventory.entity_id, expected_version: inventory.version,
        replacement: { ...inventory, version: nextUvVersion(inventory.version), value: { ...inventory.value, reserved } } },
    ],
  };
}
