import { ClientPurpose } from "../../../../../contracts/src/common.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationBudgetRevisionDraftSchema, TitrationBudgetRevisionInputSchema } from "../../../../../contracts/src/titration-budget-revision.js";
import type { TitrationBudgetRevisionDraft, TitrationBudgetRevisionInput } from "../../../../../contracts/src/titration-budget-revision.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { nominalVolumeNl, NumericError, volumeMlToNl } from "../../../domain/numeric.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code } from "./titration-segment-context.js";
import { nextTitrationIntakeVersion as next } from "./titration-intake-context.js";

type Authority = Pick<TitrationBudgetRevisionDraft["correlation"], "purpose" | "session_id" | "request_id" | "operation_id">;
type Identity = Authority & Readonly<{ commit_id: string; new_pause_id: string; now_ms: number }>;
type Current = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
const validateInput = createValidator(TitrationBudgetRevisionInputSchema);
const validateCommit = createValidator(TitrationBudgetRevisionDraftSchema);

function check(condition: boolean, code = Code.InvalidState): asserts condition {
  if (!condition) throw new TitrationSegmentError(code);
}

function requireBudgetPause({ task, device }: Current, input: TitrationBudgetRevisionInput, identity: Identity) {
  const { status, pause, task_version, plan_revision, cancel_intent, inflight_unit, updated_at } = task.value;
  check(task.entity_id === input.task_id && task_version === input.expected_task_version && plan_revision === input.expected_plan_revision);
  check(status === TaskStatus.Paused && pause !== null && !pause.locked && pause.pause_id === input.pause_id
    && (pause.reason === PauseReason.BudgetExhausted
      || (pause.reason === PauseReason.VisionUnavailable && pause.allowed_operations.includes(TaskAllowedOperation.ReviseBudget))));
  check(!cancel_intent && inflight_unit === null && device.value.unresolved_effects.length === 0);
  check(identity.new_pause_id !== pause.pause_id && identity.now_ms >= Date.parse(updated_at), Code.InvalidInput);
  check(identity.purpose === ClientPurpose.Management || identity.purpose === ClientPurpose.Mcp, Code.InvalidInput);
  return pause;
}

function finalReviewAction(task: SimulationTaskEntity) {
  const { progress, action_index, action_ids, plan_revision, plan } = task.value;
  const action = plan.move_list[action_index];
  check(action?.action === ActionType.Titrate && progress?.action === ActionType.Titrate && !progress.completed
    && progress.stage === TitrationStage.FinalReview && progress.endpoint === null);
  check(progress.action_id === action_ids[action_index]
    && progress.action_index === action_index && progress.plan_revision === plan_revision);
  return { action, progress };
}
export function pausedTitration(current: Current, input: TitrationBudgetRevisionInput, identity: Identity) {
  const pause = requireBudgetPause(current, input, identity);
  const { action, progress } = finalReviewAction(current.task);
  check(pause.action_id === progress.action_id);
  check(progress.dose_epoch === null && progress.active_segment === null && progress.pending_unit_id === null
    && progress.reserved_steps === "0" && progress.refill_request === null);
  return { action, progress };
}

function budgetFor(task: SimulationTaskEntity, progress: ReturnType<typeof pausedTitration>["progress"]) {
  const { budgets, snapshot } = task.value;
  const calibration = snapshot.calibrations.SYRINGE;
  const budget = findUnique(budgets, entry => entry.action_id === progress.action_id && entry.action_index === progress.action_index);
  check(budget !== undefined && budget.budget_nl === progress.budget_nl && budget.used_steps === progress.used_steps
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budgets.every(entry => entry.reserved_steps === "0"));
  return { budget, calibration };
}

function followingBudget(task: SimulationTaskEntity, tube: number): bigint {
  const { action_index, budgets, plan } = task.value;
  return budgets.reduce((sum, budget) => {
    const action = plan.move_list[budget.action_index];
    return budget.action_index > action_index && action && "target_tube" in action && action.target_tube === tube ? sum + BigInt(budget.budget_nl) : sum;
  }, 0n);
}

export function revisedVolume(task: SimulationTaskEntity, input: TitrationBudgetRevisionInput, context: ReturnType<typeof pausedTitration>) {
  const { budget, calibration } = budgetFor(task, context.progress), tube = context.action.target_tube;
  const target = findUnique(task.value.snapshot.layout.targets, entry => entry.tube_id === tube);
  check(target !== undefined);
  try {
    const declared = volumeMlToNl(input.declared_current_volume_ml), added = volumeMlToNl(input.additional_budget_ml);
    const capacity = volumeMlToNl(target.capacity_ml), total = BigInt(budget.budget_nl) + added;
    const used = nominalVolumeNl(BigInt(budget.used_steps), calibration);
    const denominator = BigInt(used.denominator), numerator = BigInt(used.numerator);
    check(added > 0n && declared >= 0n && declared <= capacity, Code.InvalidInput);
    check(BigInt(budget.budget_nl) * denominator >= numerator);
    const maximum = (declared + total + followingBudget(task, tube)) * denominator - numerator;
    check(maximum <= capacity * denominator, Code.BudgetExceeded);
    return { budget, total: total.toString(), declared_current_nl: declared.toString(), additional_budget_nl: added.toString() };
  } catch (error) {
    if (error instanceof NumericError) throw new TitrationSegmentError(Code.InvalidInput);
    throw error;
  }
}

export function prepareTitrationBudgetRevision(current: Current, input: TitrationBudgetRevisionInput, identity: Identity): TitrationBudgetRevisionDraft {
  check(validateInput(input).valid && input.reason.trim().length > 0 && input.authorization_source.trim().length > 0, Code.InvalidInput);
  const { task, device } = current, context = pausedTitration(current, input, identity);
  const { budget, total, declared_current_nl, additional_budget_nl } = revisedVolume(task, input, context);
  const { progress } = context, { commit_id, new_pause_id, now_ms, ...authority } = identity;
  const plan_revision = next(task.value.plan_revision), action_id = progress.action_id;
  const draft = validateCommit({ event_type: JournalEventType.BudgetRevisionCommitted, commit_id, input_event_ids: [], settlement_keys: [],
    correlation: { ...authority, task_id: task.entity_id, action_id },
    payload: { action_result: null, input, new_pause_id, device_id: device.entity_id, expected_device_version: device.version,
      declared_current_nl, additional_budget_nl, now_ms },
    changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version,
      replacement: { ...task, version: next(task.version), value: { ...task.value, plan_revision, task_version: next(task.value.task_version),
        progress_seq: next(task.value.progress_seq), updated_at: new Date(now_ms).toISOString(),
        budgets: task.value.budgets.map(entry => entry === budget ? { ...entry, budget_nl: total } : entry),
        progress: { ...progress, plan_revision, budget_nl: total, final_review: null, stage: TitrationStage.Vision, node_index: next(progress.node_index) },
        pause: { pause_id: new_pause_id, action_id, locked: false, reason: PauseReason.ManualPause, reconciliation_id: null,
          allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Resume],
          required_items: [{ kind: TaskRequirementKind.VisionReady, vision_session_id: progress.vision_session_id }] },
      } },
    }],
  });
  check(draft.valid, Code.InvalidInput);
  return immutableCopy(draft.value);
}
