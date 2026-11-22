import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { RefillRequestPhase, RefillStage } from "../../../../../contracts/src/titration-progress.js";
import type { SavedTitrationRefill } from "../../../../../contracts/src/titration-refill.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { RefillVisionWindowDraftSchema, VisionContextOperation, refillVisionWindowSettlementKey } from "../../../../../contracts/src/vision-window-commit.js";
import type { RefillVisionWindowDraft, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { fixedTitrationProject } from "../../actions/titration-inspection-context.js";
import { TitrationDispenseValveContext } from "../../actions/titration-dispense-valve-context.js";
import type { TitrationVisionInput } from "../../actions/titration-vision-context.js";
import { requireExecutableVisionWindow } from "./prepare-next-vision-window.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as Code } from "../titration/titration-segment-context.js";
import { nextTitrationIntakeVersion as next } from "../titration/titration-intake-context.js";

type Input = Pick<TitrationVisionInput, "task" | "device">;
export type SavedRefillValve = Readonly<{ commit: SimulationValveEffectDraft; receipt: DurableReceipt }>;
const validCommit = createValidator(RefillVisionWindowDraftSchema);
const validValve = createValidator(SimulationValveEffectDraftSchema);
function check(condition: boolean, code = Code.InvalidState): asserts condition { if (!condition) throw new TitrationSegmentError(code); }
function requireValveSettlement(input: Input, refill: SavedTitrationRefill, valve: SavedRefillValve) {
  check(validValve(valve.commit).valid && valve.commit.payload.phase === EffectCommitPhase.Settle);
  check(matchesPublishedEntity(input.task, valve.commit.changes[0].replacement) && matchesPublishedEntity(input.device, valve.commit.changes[1].replacement));
  check(valve.receipt.storage_epoch === refill.receipt.storage_epoch && valve.receipt.record_seq > refill.receipt.record_seq);
}
function requireRefillIdentity(actionProgress: ActiveTitrationProgress, started: Input["task"]["value"]["progress"]): void {
  check(started?.action === actionProgress.action && started.refill_request !== null && actionProgress.node_id === started.node_id
    && actionProgress.used_steps === started.used_steps && actionProgress.budget_nl === started.budget_nl);
  check(sameValue(actionProgress.refill_request, { ...started.refill_request, phase: RefillRequestPhase.Ready }));
}
export function readyActionProgress(input: Input, refill: SavedTitrationRefill, valve: SavedRefillValve) {
  requireValveSettlement(input, refill, valve);
  const actionProgress = input.task.value.progress, started = refill.commit.changes[0].replacement.value.progress;
  check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.stage === TitrationStage.Refill && actionProgress.refill_stage === RefillStage.Done);
  check(actionProgress.transfer_progress?.stage === TransferStage.Done && actionProgress.refill_request?.phase === RefillRequestPhase.Ready);
  requireRefillIdentity(actionProgress, started);
  return { actionProgress, transfer: actionProgress.transfer_progress, request: actionProgress.refill_request };
}
function requireBindingOwner(original: SavedTitrationRefill["commit"]["payload"]["binding"], input: Input, actionProgress: ActiveTitrationProgress): void {
  check(original.task_id === input.task.entity_id && original.device_id === input.device.entity_id && original.action_id === actionProgress.action_id
    && original.action_index === actionProgress.action_index && original.vision_session_id === actionProgress.vision_session_id && original.plan_revision === actionProgress.plan_revision);
}
export function checkMechanical(input: Input, refill: SavedTitrationRefill, ready: ReturnType<typeof readyActionProgress>) {
  const { actionProgress, transfer, request } = ready;
  const mechanical = TitrationDispenseValveContext.create({ ...input, task: { ...input.task, value: { ...input.task.value,
    progress: { ...actionProgress, refill_stage: RefillStage.DispenseValve, refill_request: { ...request, phase: RefillRequestPhase.Refilling },
      transfer_progress: { ...transfer, stage: TransferStage.Valve } } } } });
  const output = input.device.value.liquid_path.valve.output_us;
  check(output.knowledge === StateCertainty.Known && output.value === mechanical.command.params.pulse_width_us, Code.PreconditionFailed);
  const { definition, target_tube } = mechanical.target, action = definition.plan.move_list[actionProgress.action_index];
  check(action?.action === actionProgress.action);
  const project = fixedTitrationProject(definition, action), original = refill.commit.payload.binding;
  requireBindingOwner(original, input, actionProgress);
  check(original.target_tube === target_tube && original.vision_project_id === project.vision_project_id
    && original.vision_project_version === project.vision_project_version && original.project_hash === project.content_hash);
  requireExecutableVisionWindow(input, actionProgress, definition);
  return original;
}
export function prepareRefillVisionWindowCommit(input: Input, refill: SavedTitrationRefill, valve: SavedRefillValve, identity: VisionWindowIdentity): RefillVisionWindowDraft {
  const ready = readyActionProgress(input, refill, valve), { actionProgress, request } = ready;
  const original = checkMechanical(input, refill, ready);
  const { task, device } = input, binding = { ...original, task_version: task.value.task_version, device_version: device.version, progress_seq: task.value.progress_seq };
  const date = new Date(Math.max(identity.now_ms, Date.parse(task.value.updated_at)));
  check(Number.isFinite(date.getTime()), Code.InvalidInput);
  const replacement = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version),
    progress_seq: next(task.value.progress_seq), updated_at: date.toISOString(), progress: { ...actionProgress, stage: TitrationStage.Vision,
      node_index: next(actionProgress.node_index), refill_request: null, refill_stage: null, dose_epoch: identity.dose_epoch } } };
  const checked = validCommit({ event_type: JournalEventType.VisionContextCommitted, commit_id: identity.commit_id,
    correlation: { task_id: task.entity_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id, operation_id: identity.operation_id },
    payload: { operation: VisionContextOperation.RefillWindow, action_result: null, binding, refill_request_id: request.request_id,
      refill_event_id: refill.receipt.event_id, valve_operation_id: valve.commit.correlation.operation_id, settlement_event_id: valve.receipt.event_id,
      dose_epoch: identity.dose_epoch, now_ms: identity.now_ms }, input_event_ids: [refill.receipt.event_id, valve.receipt.event_id],
    settlement_keys: [refillVisionWindowSettlementKey(refill.receipt.event_id)], changes: [{ entity_kind: task.entity_kind, entity_id: task.entity_id,
      expected_version: task.version, replacement }] });
  check(checked.valid, Code.InvalidInput);
  return immutableCopy(checked.value);
}
