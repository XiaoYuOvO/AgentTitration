import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { TitrationFinalReviewStartDraftSchema, TitrationLifecycleOperation } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationFinalReviewStartDraft } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedTitrationSegment } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import { minimumRequestNl, quantizeVolumeNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { settledVisionBasis } from "../core/prepare-next-vision-window.js";
import { nextTitrationIntakeVersion as next } from "./titration-intake-context.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code } from "./titration-segment-context.js";

type Input = Parameters<typeof settledVisionBasis>[0];
type Identity = Readonly<{ commit_id: string; operation_id: string; final_review_id: string; now_ms: number }>;
const validCommit = createValidator(TitrationFinalReviewStartDraftSchema);
function check(condition: boolean, code = Code.InvalidState): asserts condition {
  if (!condition) throw new TitrationSegmentError(code);
}
export function requireExhaustedBudget(input: Input, actionProgress: ReturnType<typeof settledVisionBasis>["actionProgress"], definition: ValidatedTaskDefinition): void {
  check([actionProgress.refill_request, actionProgress.refill_stage, actionProgress.final_review, actionProgress.endpoint, actionProgress.clean_progress].every(value => value === null));
  const calibration = definition.snapshot.calibrations.SYRINGE;
  const budgets = input.task.value.budgets;
  const budget = budgets.find(entry => entry.action_id === actionProgress.action_id && entry.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === actionProgress.budget_nl && budget.used_steps === actionProgress.used_steps);
  check(budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version);
  check(budgets.every(entry => entry.reserved_steps === "0"));
  const minimum = quantizeVolumeNl(minimumRequestNl(calibration), calibration);
  const remaining = remainingBudgetSteps(BigInt(actionProgress.budget_nl), BigInt(actionProgress.used_steps), 0n, calibration);
  check(remaining < minimum);
}
export function prepareTitrationFinalReview(input: Input, saved: SavedTitrationSegment, identity: Identity): TitrationFinalReviewStartDraft {
  const { settled, actionProgress } = settledVisionBasis(input, saved);
  const definition = ValidatedTaskDefinition.create(input.task);
  check(definition !== undefined);
  requireExhaustedBudget(input, actionProgress, definition);
  const { task } = input, binding = settled.commit.payload.binding;
  const start = new Date(Math.max(identity.now_ms, Date.parse(task.value.updated_at)));
  const deadline = new Date(start.getTime() + definition.snapshot.actions.vision_final_review_timeout_ms);
  check(Number.isFinite(deadline.getTime()), Code.InvalidInput);
  const replacement = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version),
    progress_seq: next(task.value.progress_seq), updated_at: start.toISOString(), progress: { ...actionProgress, stage: TitrationStage.FinalReview,
      node_index: next(actionProgress.node_index), final_review: { final_review_id: identity.final_review_id, progress_seq: task.value.progress_seq,
        deadline_at: deadline.toISOString(), conclusion: null } } } };
  const event = settled.receipt.event_id;
  const checked = validCommit({ event_type: JournalEventType.TitrationLifecycleCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: actionProgress.action_id, vision_session_id: actionProgress.vision_session_id, operation_id: identity.operation_id },
    payload: { operation: TitrationLifecycleOperation.BeginFinalReview, action_result: null, binding,
      segment_request_id: settled.commit.payload.request.request_id, settlement_event_id: event, final_review_id: identity.final_review_id, now_ms: identity.now_ms },
    input_event_ids: [event], settlement_keys: [`vision/settlement/${event}/final_review`],
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }] });
  check(checked.valid, Code.InvalidInput);
  return immutableCopy(checked.value);
}
