import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { EntityKind, Uuid } from "../../../../contracts/src/common.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import type { ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ExactRational } from "../../domain/numeric.js";
import { UvActionContext, UvInspectContext } from "../actions/uv-context.js";
import type { ActionContext, ActionIdentity } from "../actions/action-command.js";
import { UvAction } from "../actions/uv-action.js";
import { validateUvActionDecision } from "../actions/validated-uv-decision.js";
import { rethrowUvActionError } from "./uv-action-error.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";
import type { UvEffectTransition } from "./uv-task-types.js";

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
function reservationIdentity(input: ActionContext, identity: ActionIdentity<ActionType.Uv>) {
  const execution = input.execution_identity, value = input.task.value, validId = createValidator(Uuid);
  ensure(execution !== undefined && [execution.unit_id, execution.operation_id, execution.pause_id, identity.action_id, identity.node_id]
    .every(id => validId(id).valid), UvTransitionErrorCode.InvalidIdentity);
  ensure(identity.action_index === 0 && value.action_ids.length === 1 && identity.action_id === value.action_ids[0]
    && input.device.entity_id === input.device.value.device_id, UvTransitionErrorCode.InvalidIdentity);
  return execution;
}
function acceptedAction(input: ActionContext) {
  const value = input.task.value, action = value.plan.move_list[0];
  ensure(value.status === TaskStatus.Accepted && value.plan.move_list.length === 1 && action?.action === ActionType.Uv
    && value.action_index === 0 && value.progress === null && value.inflight_unit === null);
  checkAcceptedState(value);
  return action;
}
function checkAcceptedState(value: ActionContext["task"]["value"]): void {
  ensure(value.pause === null && !value.cancel_intent && value.started_at === null && value.finished_at === null && value.budgets.length === 1);
}
function prepareReservation(input: ActionContext, identity: ActionIdentity<ActionType.Uv>, definition?: ValidatedTaskDefinition) {
  const fixed = definition ?? ValidatedTaskDefinition.create(input.task);
  ensure(fixed !== undefined);
  const current = fixed.current(input.task);
  ensure(current !== undefined);
  const context = structuredClone({ ...input, task: current }), execution = reservationIdentity(context, identity), action = acceptedAction(context);
  const now = new Date(context.now_ms).toISOString();
  const running: ActionContext = { ...context, task: { ...current, value: { ...current.value, status: TaskStatus.Running, started_at: now } } };
  return { context, execution, action, fixed, now, running };
}
function inspectReservation(prepared: ReturnType<typeof prepareReservation>, identity: ActionIdentity<ActionType.Uv>) {
  const { action, running, fixed } = prepared, command = new UvAction();
  try {
    const progress = command.initialProgress(action, identity, running);
    const inspect = UvInspectContext.create(UvActionContext.create(action, progress, running, fixed));
    if (!(inspect instanceof UvInspectContext)) throw new UvTransitionError(UvTransitionErrorCode.PreconditionFailed, inspect.pause);
    const decision = validateUvActionDecision(progress, running, command.nextInspect(inspect));
    if (decision.kind === ActionDecisionKind.Pause) throw new UvTransitionError(UvTransitionErrorCode.PreconditionFailed, decision.pause);
    ensure(decision.kind === ExecutionUnitKind.Device);
    ensure(inspect.sourceBudget.source.kind === SourceContainerKind.Fixed, UvTransitionErrorCode.PreconditionFailed);
    return { progress, decision, inspect };
  } catch (error) { rethrowUvActionError(error); }
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: PhysicalKnowledge.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservePhysical<T>(state: PhysicalEvidence & Readonly<{ value: T }>, device_state_version: number) {
  return { knowledge: PhysicalKnowledge.Unknown as const, value: null, basis: null, evidence_ids: [], device_state_version,
    unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: {
      value: state.value, basis: state.basis, evidence_ids: state.evidence_ids, device_state_version: state.device_state_version,
    } };
}
function reserveDevice(context: ActionContext) {
  const device = context.device, deviceVersion = nextUvVersion(device.value.device_state_version), uv = device.value.resources.UV;
  return { ...device, version: nextUvVersion(device.version), value: { ...device.value, device_state_version: deviceVersion,
    resources: { ...device.value.resources, UV: { ...uv,
      position: uv.position.knowledge === PhysicalKnowledge.Known ? reservePhysical(uv.position, deviceVersion) : uv.position,
      board_position: uv.board_position.knowledge === PhysicalKnowledge.Known ? reservePhysical(uv.board_position, deviceVersion) : uv.board_position,
      stopped: uv.stopped.knowledge === PhysicalKnowledge.Known ? reservePhysical(uv.stopped, deviceVersion) : uv.stopped,
    } },
  } };
}
function reserveTask(prepared: ReturnType<typeof prepareReservation>, stage: ReturnType<typeof inspectReservation>, steps: bigint) {
  const task = prepared.context.task, value = task.value, { progress, decision } = stage;
  return { ...task, version: nextUvVersion(task.version), value: { ...value, status: TaskStatus.Running, started_at: prepared.now, updated_at: prepared.now,
    task_version: nextUvVersion(value.task_version), progress_seq: nextUvVersion(value.progress_seq),
    progress: { ...progress, pending_unit_id: decision.unit_id, dependency_versions: decision.dependency_versions }, inflight_unit: decision,
    budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: steps.toString() })),
  } };
}
export function reserveUvTask(input: ActionContext, identity: ActionIdentity<ActionType.Uv>, definition?: ValidatedTaskDefinition): UvEffectTransition {
  const prepared = prepareReservation(input, identity, definition), stage = inspectReservation(prepared, identity);
  const { context, execution } = prepared, { task, device } = context, inventory = stage.inspect.inventory;
  const steps = stage.inspect.base.total, amount = nominalVolumeNl(steps, task.value.snapshot.calibrations.UV);
  const reserved = adjustUvVolume(inventory.value.reserved, amount, 1);
  const updatedTask = reserveTask(prepared, stage, steps), updatedDevice = reserveDevice(context);
  return { phase: EffectCommitPhase.Reserve, input_event_ids: [], settlement_keys: [singleMemberSettlementKey(execution.operation_id, EffectCommitPhase.Reserve)], action_result: null,
    changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: updatedTask },
      { entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement: updatedDevice },
      { entity_kind: EntityKind.Inventory, entity_id: inventory.entity_id, expected_version: inventory.version,
        replacement: { ...inventory, version: nextUvVersion(inventory.version), value: { ...inventory.value, reserved } } },
    ],
  };
}
