import { ActionDecisionKind, decisionProgress } from "../../../../../contracts/src/action-decision.js";
import type { DoneDecision, WaitDecision } from "../../../../../contracts/src/action-decision.js";
import { WaitProgressSchema, WaitStage } from "../../../../../contracts/src/action-progress.js";
import type { ActionProgress, WaitProgress } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../../contracts/src/plan.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskCommitOperation } from "../../../../../contracts/src/task-commit.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import type { LocalTaskOperation } from "../../../../../contracts/src/task-runtime-schema.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { immutableActionContext } from "../../actions/action-command.js";
import type { ActionCommand, ActionContext } from "../../actions/action-command.js";
import type { ActionDecisionRegistry } from "../../actions/action-decision-registry.js";

export enum LocalTaskTransitionErrorCode {
  InvalidTask = "INVALID_TASK", InvalidOperation = "INVALID_OPERATION", InvalidState = "INVALID_STATE",
  VersionConflict = "VERSION_CONFLICT", UnsupportedAction = "UNSUPPORTED_ACTION", UnregisteredAction = "UNREGISTERED_ACTION",
  InvalidTime = "INVALID_TIME", ResourceExhausted = "RESOURCE_EXHAUSTED", InvalidDecision = "INVALID_DECISION",
}
export class LocalTaskTransitionError extends Error {
  constructor(readonly code: LocalTaskTransitionErrorCode) { super(code); this.name = "LocalTaskTransitionError"; }
}
export function checkLocal(condition: boolean, code: LocalTaskTransitionErrorCode): asserts condition {
  if (!condition) throw new LocalTaskTransitionError(code);
}
export function validLocalTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= -62_167_219_200_000 && value <= 253_402_300_799_999;
}
const validId = createValidator(Uuid);
function validOperation(operation: LocalTaskOperation): boolean {
  if (operation.kind === TaskCommitOperation.Advance) return validId(operation.node_id).valid;
  return Number.isSafeInteger(operation.expected_task_version) && operation.expected_task_version >= 1
    && (operation.kind !== TaskCommitOperation.Pause || validId(operation.pause_id).valid);
}
const validateProgress = createValidator(WaitProgressSchema);
const E = LocalTaskTransitionErrorCode;
function isWaitProgress(progress: ActionProgress): progress is WaitProgress { return progress.action === ActionType.Wait; }

function withinTimeRange(time: number, earliest: number, latest: number): boolean {
  return validLocalTime(time) && earliest <= time && time <= latest;
}
function checkWaitDeadline(progress: ActionProgress | null, earliest: number): void {
  if (progress?.action === ActionType.Wait && progress.deadline_at !== null) {
    const deadline = Date.parse(progress.deadline_at);
    checkLocal(validLocalTime(deadline) && deadline >= earliest, E.InvalidTime);
  }
}
function checkTimes(task: SimulationTask, now_ms: number): string {
  const created = Date.parse(task.created_at), updated = Date.parse(task.updated_at);
  const started = task.started_at === null ? null : Date.parse(task.started_at);
  const finished = task.finished_at === null ? null : Date.parse(task.finished_at);
  checkLocal(validLocalTime(now_ms) && validLocalTime(created) && withinTimeRange(updated, created, now_ms), E.InvalidTime);
  if (started !== null) checkLocal(withinTimeRange(started, created, updated), E.InvalidTime);
  const earliest = started ?? created;
  if (finished !== null) checkLocal(withinTimeRange(finished, earliest, updated), E.InvalidTime);
  checkWaitDeadline(task.progress, earliest);
  return new Date(now_ms).toISOString();
}

export class LocalTaskContext {
  private constructor(
    private readonly source: ActionContext, readonly operation: LocalTaskOperation,
    readonly definition: ValidatedTaskDefinition, readonly entity: SimulationTaskEntity,
    readonly action_id: string, readonly now: string,
  ) { Object.freeze(this); }

  static create(input: ActionContext, operation: LocalTaskOperation, definition?: ValidatedTaskDefinition): LocalTaskContext {
    const captured = ValidatedTaskDefinition.capture(input.task, definition);
    checkLocal(captured !== undefined, E.InvalidTask);
    const { task: entity, definition: fixed } = captured;
    const task = entity.value, action = task.plan.move_list[task.action_index], action_id = task.action_ids[task.action_index];
    checkLocal(action !== undefined && action_id !== undefined, E.InvalidTask);
    checkLocal(task.progress === null || (task.progress.action === action.action && task.progress.action_id === action_id
      && task.progress.action_index === task.action_index), E.InvalidTask);
    checkLocal(task.pause === null || task.pause.action_id === action_id, E.InvalidTask);
    checkLocal(validOperation(operation), E.InvalidOperation);
    const now = checkTimes(task, input.now_ms);
    return new LocalTaskContext(immutableActionContext(input, entity), immutableCopy(operation), fixed, entity, action_id, now);
  }

  get input(): ActionContext { return this.source; }
  get task(): SimulationTask { return this.entity.value; }

  checkManagementVersion(expected: number): void { checkLocal(expected === this.task.task_version, E.VersionConflict); }

  requireWaitExecution(): Readonly<{ action: Readonly<ActionOf<ActionType.Wait>>; progress: WaitProgress | null }> {
    const task = this.task, action = task.plan.move_list[task.action_index], progress = task.progress;
    checkLocal(action?.action === ActionType.Wait, E.UnsupportedAction);
    checkLocal(!task.cancel_intent && task.inflight_unit === null && (progress === null || progress.pending_unit_id === null), E.InvalidState);
    checkLocal(task.finished_at === null && (progress === null || (!progress.completed && task.started_at !== null)), E.InvalidState);
    if (task.status === TaskStatus.Accepted) {
      checkLocal(progress === null && task.started_at === null && task.pause === null, E.InvalidState);
    } else if (task.status === TaskStatus.Running) {
      checkLocal(task.started_at !== null && task.pause === null, E.InvalidState);
    }
    checkLocal(progress === null || isWaitProgress(progress), E.InvalidTask);
    return { action, progress };
  }

  checkManualPause(operation: TaskAllowedOperation.Resume | TaskAllowedOperation.Cancel): void {
    const pause = this.task.pause;
    checkLocal(pause !== null && !pause.locked && pause.reason === PauseReason.ManualPause && pause.reconciliation_id === null, E.InvalidState);
    checkLocal(pause.allowed_operations.some((allowed) => allowed === operation), E.InvalidState);
    if (operation === TaskAllowedOperation.Resume) checkLocal(pause.required_items.length === 0, E.InvalidState);
  }
}

export class WaitAdvanceContext {
  private constructor(readonly local: LocalTaskContext, readonly action: Readonly<ActionOf<ActionType.Wait>>, readonly progress: WaitProgress,
    private readonly command: ActionCommand<ActionType.Wait>) { Object.freeze(this); }

  static create(local: LocalTaskContext, registry: ActionDecisionRegistry, node_id: string): WaitAdvanceContext {
    const { action, progress } = local.requireWaitExecution(), command = registry.resolve(ActionType.Wait);
    const input = progress ?? command.initialProgress(action, { action_id: local.action_id, action_index: local.task.action_index, node_id }, local.input);
    if (progress === null) {
      checkLocal(validateProgress(input).valid && input.action_id === local.action_id && input.action_index === local.task.action_index
        && input.pending_unit_id === null && !input.completed && input.node_id === node_id && input.node_index === 0
        && input.deadline_at === null, E.InvalidDecision);
    }
    return new WaitAdvanceContext(local, action, immutableCopy(input), command);
  }

  decide(): WaitDecision | DoneDecision {
    const decision = this.command.next(this.action, this.progress, this.local.input), input = this.progress;
    checkLocal(decision.kind === ActionDecisionKind.Wait || decision.kind === ActionDecisionKind.Done, E.InvalidDecision);
    const expected: WaitProgress = decision.kind === ActionDecisionKind.Wait
      ? { ...input, deadline_at: decision.deadline_at }
      : { ...input, node_index: input.node_index + 1, stage: WaitStage.Done, completed: true };
    checkLocal(sameValue(decisionProgress(decision), expected), E.InvalidDecision);
    if (decision.kind === ActionDecisionKind.Wait) {
      checkLocal(validLocalTime(Date.parse(decision.deadline_at)) && Date.parse(decision.deadline_at) > this.local.input.now_ms
        && (input.deadline_at === null || input.deadline_at === decision.deadline_at), E.InvalidDecision);
    } else {
      checkLocal(input.deadline_at !== null && Date.parse(input.deadline_at) <= this.local.input.now_ms
        && Date.parse(decision.result.completed_at) === this.local.input.now_ms, E.InvalidDecision);
    }
    return decision;
  }
}
