import { settledTitrationDose } from "../titration/prepare-titration-residue.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { FinalReviewOutcome, TitrationFinalReviewResolutionDraftSchema, TitrationLifecycleOperation } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedFinalReviewStart, TitrationFinalReviewResolutionDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationConclusion } from "../../../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { nextTitrationIntakeVersion as next } from "../titration/titration-intake-context.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code } from "../titration/titration-segment-context.js";

export type FinalReviewResolutionInput = Readonly<{ commit_id: string; operation_id: string; final_review_id: string;
  outcome: FinalReviewOutcome; pause_id: string | null; now_ms: number }>;
const validCommit = createValidator(TitrationFinalReviewResolutionDraftSchema);
function check(condition: boolean): asserts condition { if (!condition) throw new TitrationSegmentError(Code.InvalidState); }
function withinReviewPeriod(input: FinalReviewResolutionInput, start: number, deadline: number): boolean {
  return Number.isSafeInteger(input.now_ms) && input.now_ms >= start
    && (input.outcome === FinalReviewOutcome.Timeout ? input.now_ms >= deadline : input.now_ms < deadline);
}
export function unresolvedReview(task: SimulationTaskEntity, saved: SavedFinalReviewStart, input: FinalReviewResolutionInput) {
  check(matchesPublishedEntity(task, saved.commit.changes[0].replacement));
  const value = task.value, actionProgress = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.stage === TitrationStage.FinalReview && actionProgress.endpoint === null);
  check(actionProgress.final_review !== null && actionProgress.final_review.conclusion === null && actionProgress.final_review.final_review_id === input.final_review_id);
  check(settledTitrationDose(actionProgress));
  const start = Date.parse(value.updated_at), deadline = Date.parse(actionProgress.final_review.deadline_at);
  check(withinReviewPeriod(input, start, deadline));
  return { actionProgress, review: actionProgress.final_review };
}
type Review = ReturnType<typeof unresolvedReview>;
type Transition = Pick<SimulationTaskEntity["value"], "progress" | "status" | "pause">;
abstract class Resolution {
  abstract transition(review: Review, input: FinalReviewResolutionInput, saved: SavedFinalReviewStart): Transition;
}
class BudgetPause extends Resolution {
  constructor(private readonly conclusion: TitrationConclusion.NeedsMore | null) { super(); }
  override transition({ actionProgress, review }: Review, input: FinalReviewResolutionInput): Transition {
    const pause_id = input.pause_id;
    check(pause_id !== null);
    return { status: TaskStatus.Paused, progress: { ...actionProgress, final_review: { ...review, conclusion: this.conclusion } },
      pause: { pause_id, action_id: actionProgress.action_id, reason: PauseReason.BudgetExhausted, locked: false, reconciliation_id: null,
        allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.ReviseBudget],
        required_items: [{ kind: TaskRequirementKind.BudgetRevision, action_id: actionProgress.action_id, plan_revision: actionProgress.plan_revision }] } };
  }
}
class CompletedReview extends Resolution {
  override transition({ actionProgress, review }: Review, input: FinalReviewResolutionInput, saved: SavedFinalReviewStart): Transition {
    check(input.pause_id === null);
    return { status: TaskStatus.Running, pause: null, progress: { ...actionProgress, stage: TitrationStage.Residue,
      final_review: { ...review, conclusion: TitrationConclusion.Completed }, endpoint: { conclusion: TitrationConclusion.Completed,
        event_id: input.commit_id, vision_session_id: actionProgress.vision_session_id, plan_revision: actionProgress.plan_revision,
        binding_id: saved.commit.payload.binding.binding_id } } };
  }
}
const resolutions: Readonly<Record<FinalReviewOutcome, Resolution>> = Object.freeze({
  [FinalReviewOutcome.NeedsMore]: new BudgetPause(TitrationConclusion.NeedsMore),
  [FinalReviewOutcome.Completed]: new CompletedReview(),
  [FinalReviewOutcome.Timeout]: new BudgetPause(null),
});
export function prepareFinalReviewResolution(task: SimulationTaskEntity, saved: SavedFinalReviewStart, input: FinalReviewResolutionInput): TitrationFinalReviewResolutionDraft {
  const review = unresolvedReview(task, saved, input), binding = saved.commit.payload.binding;
  check(Object.hasOwn(resolutions, input.outcome));
  const transition = resolutions[input.outcome].transition(review, input, saved);
  const progress = transition.progress;
  check(progress !== null);
  const replacement = { ...task, version: next(task.version), value: { ...task.value, ...transition,
    progress: { ...progress, node_index: next(progress.node_index) }, task_version: next(task.value.task_version),
    progress_seq: next(task.value.progress_seq), updated_at: new Date(input.now_ms).toISOString() } };
  const event = saved.receipt.event_id;
  const checked = validCommit({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: input.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: input.operation_id },
    payload: { operation: TitrationLifecycleOperation.ResolveFinalReview, action_result: null, binding, start_event_id: event,
      final_review_id: input.final_review_id, outcome: input.outcome, pause_id: input.pause_id, now_ms: input.now_ms },
    input_event_ids: [event], settlement_keys: [`vision/final_review/${event}/resolve`],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }] });
  check(checked.valid);
  return immutableCopy(checked.value);
}
