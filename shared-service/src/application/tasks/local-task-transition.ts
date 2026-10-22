import { createNonVisualDecisionValidator } from "../../../../contracts/src/action-decision.js";
import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import { WaitProgressSchema } from "../../../../contracts/src/action-progress.js";
import type { WaitProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTask, SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { NumericError } from "../../domain/numeric.js";
import { WaitDecisionError } from "../../domain/wait-decision.js";
import type { ActionContext } from "../actions/action-command.js";
import { ActionRegistryError } from "../actions/action-registry.js";
import type { ActionRegistry } from "../actions/action-registry.js";

export type LocalTaskOperation =
  | Readonly<{ kind: "advance"; node_id: string }>
  | Readonly<{ kind: "pause"; expected_task_version: number; pause_id: string }>
  | Readonly<{ kind: "resume"; expected_task_version: number }>
  | Readonly<{ kind: "cancel"; expected_task_version: number }>;
export type LocalTaskTransition = Readonly<{
  event_type: "effect_committed" | "task_control_committed";
  task: SimulationTaskEntity;
  action_result: ActionResult | null;
}>;
export type LocalTaskTransitionErrorCode =
  | "INVALID_TASK" | "INVALID_OPERATION" | "INVALID_STATE" | "VERSION_CONFLICT"
  | "UNSUPPORTED_ACTION" | "UNREGISTERED_ACTION" | "INVALID_TIME" | "RESOURCE_EXHAUSTED" | "INVALID_DECISION";
export class LocalTaskTransitionError extends Error {
  constructor(readonly code: LocalTaskTransitionErrorCode) { super(code); this.name = "LocalTaskTransitionError"; }
}
const validateTask = createValidator(SimulationTaskEntitySchema);
const validateProgress = createValidator(WaitProgressSchema);
const validateId = createValidator(Uuid);
const validateDecision = createNonVisualDecisionValidator();
const maximum = Number.MAX_SAFE_INTEGER;
function check(condition: boolean, code: LocalTaskTransitionErrorCode): asserts condition {
  if (!condition) throw new LocalTaskTransitionError(code);
}
function validTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= -62_167_219_200_000 && value <= 253_402_300_799_999;
}
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  const keys = Object.keys(left);
  return Array.isArray(left) === Array.isArray(right) && keys.length === Object.keys(right).length
    && keys.every((key) => Object.hasOwn(right, key) && sameValue(Reflect.get(left, key), Reflect.get(right, key)));
}
function checkTimes(task: SimulationTask, now_ms: number): string {
  const created = Date.parse(task.created_at), updated = Date.parse(task.updated_at);
  const started = task.started_at === null ? null : Date.parse(task.started_at);
  const finished = task.finished_at === null ? null : Date.parse(task.finished_at);
  check(validTime(now_ms) && validTime(created) && validTime(updated) && created <= updated && updated <= now_ms, "INVALID_TIME");
  check(started === null || (validTime(started) && created <= started && started <= updated), "INVALID_TIME");
  check(finished === null || (validTime(finished) && created <= finished && finished <= updated
    && (started === null || started <= finished)), "INVALID_TIME");
  if (task.progress?.action === "等待" && task.progress.deadline_at !== null) {
    const deadline = Date.parse(task.progress.deadline_at);
    check(validTime(deadline) && deadline >= (started ?? created), "INVALID_TIME");
  }
  return new Date(now_ms).toISOString();
}
function checkOperation(operation: LocalTaskOperation): void {
  check(operation !== null && typeof operation === "object", "INVALID_OPERATION");
  switch (operation.kind) {
    case "advance": check(validateId(operation.node_id).valid, "INVALID_OPERATION"); return;
    case "pause": check(validateId(operation.pause_id).valid, "INVALID_OPERATION"); break;
    case "resume": case "cancel": break;
    default: throw new LocalTaskTransitionError("INVALID_OPERATION");
  }
  check(Number.isSafeInteger(operation.expected_task_version) && operation.expected_task_version >= 1, "INVALID_OPERATION");
}
function candidate(entity: SimulationTaskEntity, value: SimulationTask, now: string, action_result: ActionResult | null = null): LocalTaskTransition {
  check(entity.value.budgets.every((budget) => budget.reserved_steps === "0"), "INVALID_STATE");
  const managed = value.status !== entity.value.status;
  const progressed = value.action_index !== entity.value.action_index || !sameValue(value.progress, entity.value.progress);
  check(entity.version < maximum && (!managed || entity.value.task_version < maximum)
    && (!progressed || entity.value.progress_seq < maximum), "RESOURCE_EXHAUSTED");
  const task: SimulationTaskEntity = structuredClone({ ...entity, version: entity.version + 1, value: {
    ...value, updated_at: now, task_version: entity.value.task_version + (managed ? 1 : 0),
    progress_seq: entity.value.progress_seq + (progressed ? 1 : 0),
  } });
  check(validateTask(task).valid, "INVALID_DECISION");
  return { event_type: managed ? "task_control_committed" : "effect_committed", task, action_result: structuredClone(action_result) };
}

export function transitionLocalTask(context: ActionContext, operation: LocalTaskOperation, registry: ActionRegistry): LocalTaskTransition | null {
  const entity = context.task;
  check(validateTask(entity).valid, "INVALID_TASK");
  const task = entity.value;
  check(entity.entity_id === task.task_id, "INVALID_TASK");
  const action = task.plan.move_list[task.action_index], action_id = task.action_ids[task.action_index];
  check(task.action_ids.length === task.plan.move_list.length && action !== undefined && action_id !== undefined, "INVALID_TASK");
  const progress = task.progress;
  check(progress === null || (progress.action === action.action && progress.action_id === action_id
    && progress.action_index === task.action_index), "INVALID_TASK");
  check(task.pause === null || task.pause.action_id === action_id, "INVALID_TASK");
  checkOperation(operation);
  const now = checkTimes(task, context.now_ms);
  if (operation.kind === "advance" && task.status !== "accepted" && task.status !== "running") return null;
  if (operation.kind !== "advance") check(operation.expected_task_version === task.task_version, "VERSION_CONFLICT");
  check(action.action === "等待", "UNSUPPORTED_ACTION");
  check(!task.cancel_intent && task.inflight_unit === null && (progress === null || progress.pending_unit_id === null), "INVALID_STATE");
  check(task.finished_at === null && (progress === null || (!progress.completed && task.started_at !== null)), "INVALID_STATE");
  if (task.status === "accepted") {
    check(progress === null && task.started_at === null && task.pause === null, "INVALID_STATE");
  } else if (task.status === "running") {
    check(task.started_at !== null && task.pause === null, "INVALID_STATE");
  }
  if (operation.kind === "pause") {
    check(task.status === "accepted" || task.status === "running", "INVALID_STATE");
    return candidate(entity, { ...task, status: "paused", pause: {
      pause_id: operation.pause_id, action_id, reason: "manual_pause", locked: false,
      required_items: [], reconciliation_id: null, allowed_operations: ["resume", "cancel"],
    } }, now);
  }
  if (operation.kind === "resume" || operation.kind === "cancel") {
    if (task.status === "paused") {
      const pause = task.pause;
      check(pause !== null && !pause.locked && pause.reason === "manual_pause" && pause.reconciliation_id === null, "INVALID_STATE");
      check(pause.allowed_operations.some((allowed) => allowed === operation.kind), "INVALID_STATE");
      if (operation.kind === "resume") check(pause.required_items.length === 0, "INVALID_STATE");
    } else {
      check(operation.kind === "cancel" && (task.status === "accepted" || task.status === "running"), "INVALID_STATE");
    }
    return operation.kind === "resume"
      ? candidate(entity, { ...task, status: "running", pause: null, started_at: task.started_at ?? now }, now)
      : candidate(entity, { ...task, status: "cancelled", pause: null, cancel_intent: true, finished_at: now }, now);
  }
  if (task.status === "accepted") return candidate(entity, { ...task, status: "running", started_at: now }, now);
  try {
    const command = registry.resolve("等待");
    const input = progress ?? command.initialProgress(action, { action_id, action_index: task.action_index, node_id: operation.node_id }, context);
    check(validateProgress(input).valid && input.action === "等待" && input.action_id === action_id
      && input.action_index === task.action_index && input.pending_unit_id === null && !input.completed, "INVALID_DECISION");
    if (progress === null) check(input.node_id === operation.node_id && input.node_index === 0 && input.deadline_at === null, "INVALID_DECISION");
    const decision = command.next(action, input, context);
    check(validateDecision(decision).valid && (decision.kind === "wait" || decision.kind === "done"), "INVALID_DECISION");
    const expected: WaitProgress = decision.kind === "wait"
      ? { ...input, deadline_at: decision.deadline_at }
      : { ...input, node_index: input.node_index + 1, stage: "done", completed: true };
    check(sameValue(decision.next_progress, expected), "INVALID_DECISION");
    if (decision.kind === "wait") {
      check(validTime(Date.parse(decision.deadline_at)) && Date.parse(decision.deadline_at) > context.now_ms
        && (input.deadline_at === null || input.deadline_at === decision.deadline_at), "INVALID_DECISION");
      if (sameValue(progress, decision.next_progress)) return null;
      return candidate(entity, { ...task, progress: decision.next_progress }, now);
    }
    check(input.deadline_at !== null && Date.parse(input.deadline_at) <= context.now_ms
      && Date.parse(decision.result.completed_at) === context.now_ms, "INVALID_DECISION");
    const last = task.action_index === task.plan.move_list.length - 1;
    return candidate(entity, { ...task, progress: last ? decision.next_progress : null,
      action_index: task.action_index + (last ? 0 : 1), status: last ? "succeeded" : "running",
      finished_at: last ? now : null }, now, decision.result);
  } catch (error) {
    if (error instanceof ActionRegistryError) throw new LocalTaskTransitionError("UNREGISTERED_ACTION");
    if (error instanceof WaitDecisionError) throw new LocalTaskTransitionError(error.code === "INVALID_PROGRESS" ? "INVALID_TASK" : error.code);
    if (error instanceof NumericError) throw new LocalTaskTransitionError("INVALID_TASK");
    throw error;
  }
}
