import { visionSyringeSpeed } from "../../../domain/syringe-speed.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { versionIncrement } from "../../../domain/numeric.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationTitrationSegmentReserveDraftSchema, SimulationTitrationSegmentSettleDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { SavedTitrationSegment } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { NextVisionWindowDraftSchema, VisionContextOperation, nextVisionWindowSettlementKey } from "../../../../../contracts/src/vision-window-commit.js";
import type { NextVisionWindowDraft, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import { adjustVolumeNl, minimumRequestNl, nominalVolumeNl, quantizeVolumeNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import { PumpContextError, atDispenseTarget, syringeDispenseCommand } from "../../actions/transfer/index.js";
import { fixedTitrationProject, type TitrationVisionInput } from "../../actions/titration/index.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code, titrationSegmentAllowance } from "../titration/titration-segment-context.js";

const validCommit = createValidator(NextVisionWindowDraftSchema);
const validReserve = createValidator(SimulationTitrationSegmentReserveDraftSchema), validSettle = createValidator(SimulationTitrationSegmentSettleDraftSchema);
type Input = Pick<TitrationVisionInput, "task" | "device">;
function check(condition: boolean, code = Code.InvalidState): asserts condition { if (!condition) throw new TitrationSegmentError(code); }
const next = versionIncrement(valid => check(valid, Code.InvalidInput));
export function settledVisionBasis(input: Input, saved: SavedTitrationSegment) {
  const settled = saved.settle;
  check(validReserve(saved.reserve.commit).valid && settled !== null && validSettle(settled.commit).valid, Code.InvalidInput);
  check(matchesPublishedEntity(input.task, settled.commit.changes[0].replacement) && matchesPublishedEntity(input.device, settled.commit.changes[1].replacement));
  check(sameValue(saved.reserve.commit.payload.request, settled.commit.payload.request) && sameValue(saved.reserve.commit.payload.binding, settled.commit.payload.binding));
  const value = input.task.value, actionProgress = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.stage === TitrationStage.Vision);
  check(actionProgress.dose_epoch === null && actionProgress.pending_unit_id === null && actionProgress.active_segment === null && actionProgress.reserved_steps === "0");
  return { settled, actionProgress };
}
export function requireExecutableVisionWindow(input: Input, actionProgress: ReturnType<typeof settledVisionBasis>["actionProgress"], definition: ValidatedTaskDefinition): void {
  const calibration = definition.snapshot.calibrations.SYRINGE, steps = quantizeVolumeNl(minimumRequestNl(calibration), calibration);
  const budget = findUnique(input.task.value.budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === actionProgress.budget_nl && budget.used_steps === actionProgress.used_steps && budget.reserved_steps === "0");
  if (remainingBudgetSteps(BigInt(actionProgress.budget_nl), BigInt(actionProgress.used_steps), 0n, calibration) < steps) throw new TitrationSegmentError(Code.BudgetExceeded, titrationSegmentAllowance(input, definition, actionProgress));
  const path = input.device.value.liquid_path, transfer = actionProgress.transfer_progress;
  check(path.knowledge === StateCertainty.Known && transfer !== null && transfer.location.kind === TransferLocationKind.Target, Code.PreconditionFailed);
  check(path.syringe_contents.value.source_id === transfer.source_id && path.syringe_contents.value.batch_id === transfer.batch_id, Code.PreconditionFailed);
  if (adjustVolumeNl(path.syringe_contents.value.volume_nl, nominalVolumeNl(steps, calibration), -1) === null) throw new TitrationSegmentError(Code.RefillRequired);
  const speed = visionSyringeSpeed(definition.snapshot);
  check(speed !== null, Code.PreconditionFailed);
  try { check(atDispenseTarget(input.device, definition.resolvePosition(transfer.location)), Code.PreconditionFailed); syringeDispenseCommand(definition, input.device, steps, speed); }
  catch (error) { if (error instanceof PumpContextError || error instanceof TransferLocationError) throw new TitrationSegmentError(Code.PreconditionFailed); throw error; }
}
export function prepareNextVisionWindowCommit(input: Input, saved: SavedTitrationSegment, identity: VisionWindowIdentity): NextVisionWindowDraft {
  const { settled, actionProgress } = settledVisionBasis(input, saved), definition = ValidatedTaskDefinition.create(input.task);
  check(definition !== undefined);
  const action = definition.plan.move_list[actionProgress.action_index]; check(action?.action === ActionType.Titrate);
  const original = settled.commit.payload.binding, project = fixedTitrationProject(definition, action);
  check(original.task_id === input.task.entity_id && original.device_id === input.device.entity_id && original.action_id === actionProgress.action_id
    && original.vision_session_id === actionProgress.vision_session_id && original.plan_revision === input.task.value.plan_revision);
  check(original.target_tube === action.target_tube && original.vision_project_id === project.vision_project_id
    && original.vision_project_version === project.vision_project_version && original.project_hash === project.content_hash);
  requireExecutableVisionWindow(input, actionProgress, definition);
  const task = input.task, binding = { ...original, task_version: task.value.task_version, device_version: input.device.version, progress_seq: task.value.progress_seq };
  const date = new Date(Math.max(identity.now_ms, Date.parse(task.value.updated_at))); check(Number.isFinite(date.getTime()), Code.InvalidInput);
  const replacement = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version),
    progress_seq: next(task.value.progress_seq), updated_at: date.toISOString(), progress: { ...actionProgress, node_index: next(actionProgress.node_index), dose_epoch: identity.dose_epoch } } };
  const checked = validCommit({ event_type: JournalEventType.VisionContextCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: identity.operation_id },
    payload: { operation: VisionContextOperation.NextWindow, action_result: null, binding, segment_request_id: settled.commit.payload.request.request_id,
      settlement_event_id: settled.receipt.event_id, dose_epoch: identity.dose_epoch, now_ms: identity.now_ms }, input_event_ids: [settled.receipt.event_id],
    settlement_keys: [nextVisionWindowSettlementKey(settled.receipt.event_id)], changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id, expected_version: task.version, replacement }] });
  check(checked.valid, Code.InvalidInput); return immutableCopy(checked.value);
}
