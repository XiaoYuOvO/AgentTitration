import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import type { ShakeProgress } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { ReferenceKind } from "../../../../../contracts/src/device-results.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ShakeCompletionDraftSchema, ShakeLifecycleOperation } from "../../../../../contracts/src/shake-completion-commit.js";
import type { ShakeCompletionDraft } from "../../../../../contracts/src/shake-completion-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { shakeDependencyVersions } from "./shake-position-transition.js";

export enum ShakeCompletionErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }
export class ShakeCompletionError extends Error {
  constructor(readonly code: ShakeCompletionErrorCode) { super(code); this.name = "ShakeCompletionError"; }
}
function check(condition: boolean, code = ShakeCompletionErrorCode.InvalidState): asserts condition { if (!condition) throw new ShakeCompletionError(code); }
function next(value: number): number { check(value < Number.MAX_SAFE_INTEGER); return value + 1; }
export type ShakeCompletionInput = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity; now_ms: number }>;
export type ShakeCompletionIdentity = Readonly<{ commit_id: string; operation_id: string; completion_event_id: string; correlation: Correlation }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validId = createValidator(Uuid), validCommit = createValidator(ShakeCompletionDraftSchema);
function completedProgress(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Shake && actionProgress?.action === ActionType.Shake && actionProgress.completed && actionProgress.stage === ShakeStage.Done);
  check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
  check(actionProgress.cycle_index === action.cycles && actionProgress.cycle_count === action.cycles && actionProgress.origin_steps != null && actionProgress.deadline_at === null);
  return actionProgress;
}
function stoppedAtOrigin(device: SimulationDeviceEntity, actionProgress: ShakeProgress): void {
  const value = device.value, rack = value.resources.RACK;
  check(value.unresolved_effects.length === 0 && rack.resource_version !== null && rack.reference.knowledge === StateCertainty.Known
    && rack.reference.value !== ReferenceKind.None && rack.position.knowledge === StateCertainty.Known && rack.position.value === actionProgress.origin_steps
    && rack.stopped.knowledge === StateCertainty.Known && rack.stopped.value, ShakeCompletionErrorCode.PreconditionFailed);
  check(sameValue(actionProgress.dependency_versions, shakeDependencyVersions(device)), ShakeCompletionErrorCode.PreconditionFailed);
}
export function completeShakeTaskCommit(input: ShakeCompletionInput, identity: ShakeCompletionIdentity): ShakeCompletionDraft {
  check([identity.commit_id, identity.operation_id, identity.completion_event_id].every(value => validId(value).valid), ShakeCompletionErrorCode.InvalidIdentity);
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined && validDevice(input.device).valid);
  const task = definition.current(input.task); check(task !== undefined); const actionProgress = completedProgress(task, definition);
  stoppedAtOrigin(input.device, actionProgress);
  const date = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime())); const timestamp = date.toISOString();
  const progress = { ...actionProgress, node_index: next(actionProgress.node_index) }, last = task.value.action_index === definition.plan.move_list.length - 1;
  const action_result = { schema_version: 1, completed_at: timestamp, progress,
    evidence_ids: [...new Set([identity.completion_event_id, ...input.device.value.resources.RACK.stopped.evidence_ids])] };
  const replacement = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version),
    progress_seq: next(task.value.progress_seq), updated_at: timestamp, status: last ? TaskStatus.Succeeded : TaskStatus.Running,
    action_index: task.value.action_index + (last ? 0 : 1), progress: last ? progress : null, finished_at: last ? timestamp : null } };
  const { unit_id: _unit, member_index: _member, communication_generation: _generation, pico_request_id: _pico, ...trace } = identity.correlation;
  const checked = validCommit({ event_type: JournalEventType.ShakeLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { ...trace, task_id: task.entity_id, action_id: actionProgress.action_id, operation_id: identity.operation_id }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }],
    payload: { operation: ShakeLifecycleOperation.Complete, device_id: input.device.entity_id, expected_device_version: input.device.version,
      now_ms: input.now_ms, completion_event_id: identity.completion_event_id, action_result } });
  check(checked.valid); return immutableCopy(checked.value);
}
