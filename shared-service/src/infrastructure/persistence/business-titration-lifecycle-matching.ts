import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { verifiedDispositionProgress } from "../../application/tasks/titration/dispose-titration-residue.js";
import { DeliveredPostCleanCycleContext } from "../../application/tasks/cleaning/delivered-post-clean-cycle-context.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { clearedResidueDevice } from "../../application/tasks/core/residue-device.js";
import { intakeDependencyVersions } from "../../application/actions/water-transfer-dependencies.js";
import { TitrationIntakeError, nextTitrationIntakeVersion } from "../../application/tasks/titration/titration-intake-context.js";
import { TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { TitrationVisionError } from "../../application/actions/titration-vision-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationLifecycleDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationIntakeContext } from "../../application/tasks/titration/titration-intake-context.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { TitrationTargetContext } from "../../application/tasks/titration/titration-target-context.js";
import { VisionRunControlKind } from "../../../../contracts/src/vision-run-control.js";
import { RefillRequestPhase, RefillStage } from "../../../../contracts/src/titration-progress.js";
import { requireExhaustedBudget } from "../../application/tasks/titration/prepare-titration-final-review.js";
import { settledVisionBasis } from "../../application/tasks/core/prepare-next-vision-window.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { matchesTitrationStep, matchesSingleEvidence, matchesPause, titrationEntity } from "./business-titration-step.js";
import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TitrationConclusion } from "../../../../contracts/src/titration-progress.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../contracts/src/task-state.js";
import { unresolvedReview } from "../../application/tasks/core/resolve-titration-final-review.js";
import { unavailablePause, visionControlProgress } from "../../application/tasks/titration/record-titration-vision-control.js";
import { confirmedEndpoint, residuePause } from "../../application/tasks/titration/prepare-titration-residue.js";
import { completionBasis, completeDevice } from "../../application/tasks/core/complete-titration.js";
import type { PositionAnchor } from "./business-position-anchor.js";
import { residuePositionMatches } from "./residue-position-matching.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { unknownDoseBasis } from "../../application/tasks/titration/pause-unknown-titration-dose.js";
import { confirmedStop, lostWindowProgress } from "../../application/tasks/core/pause-titration-vision-window.js";
import type { DurableFact } from "./business-commit-state.js";
import { reservedEffectEvidence } from "./reserved-effect-facts.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import type { TitrationVisionState } from "./vision-ready-ledger.js";
import { sameValue } from "../../domain/collections.js";
import { titrationInspectionMatches } from "./business-titration-inspection-matching.js";
import type { TitrationRefillLedger, TitrationRefillState } from "./titration-refill-ledger.js";

type State = TitrationRefillState & Readonly<{ facts: ReadonlyMap<string, DurableFact>; refills: TitrationRefillLedger; anchors: ReadonlyMap<string, PositionAnchor>; windows: Pick<TitrationVisionState, "readLatest" | "readFinalReview" | "readEndpoint"> }>;
type CommitMap = { [O in TitrationLifecycleOperation]: Extract<TitrationLifecycleDraft, { payload: { operation: O } }> };
abstract class TitrationLifecycleMatcher<O extends TitrationLifecycleOperation> { abstract matches(state: State, draft: CommitMap[O]): boolean; }
function visionTraceMatches(trace: Correlation, binding: VisionBinding): boolean {
  return trace.task_id === binding.task_id && trace.action_id === binding.action_id && trace.vision_session_id === binding.vision_session_id;
}
function latestBinding(state: State, binding: VisionBinding): boolean {
  const ready = state.windows.readLatest(binding.task_id);
  return !!ready && sameVisionScope(ready.ready.binding, binding);
}

class InspectMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Inspect> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.Inspect]): boolean { return titrationInspectionMatches(state.entities, draft); }
}
class IntakeMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareIntake> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareIntake]): boolean {
    const entities = state.entities, task = titrationEntity(entities, EntityKind.Task, draft.changes[0].entity_id), device = titrationEntity(entities, EntityKind.Device, draft.payload.device_id), inventory = titrationEntity(entities, EntityKind.Inventory, draft.payload.inventory_id);
    if (device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const context = TitrationIntakeContext.create({ task, device, inventories: [inventory], now_ms: draft.payload.now_ms });
    const { actionProgress, source, definition, selected_steps } = context, node_id = draft.payload.transfer_node_id;
    if (node_id === actionProgress.node_id || actionProgress.node_id !== draft.payload.parent_node_id || actionProgress.action_id !== draft.correlation.action_id) return false;
    const calibration = definition.snapshot.calibrations.SYRINGE;
    return matchesTitrationStep(task, draft.changes[0].replacement, draft.payload.now_ms, { dependency_versions: context.dependencies(),
      transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: source.source_id },
        selected_steps: selected_steps.toString(), confirmed_steps: "0", source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: calibration.calibration_id, calibration_version: calibration.version, node_id, pending_unit_id: null } });
  }
}
class TargetMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareTarget> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareTarget]): boolean {
    const entities = state.entities, task = titrationEntity(entities, EntityKind.Task, draft.changes[0].entity_id), device = titrationEntity(entities, EntityKind.Device, draft.payload.device_id);
    if (device.version !== draft.payload.expected_device_version) return false;
    const context = TitrationTargetContext.create({ task, device, now_ms: draft.payload.now_ms });
    const { actionProgress, source, definition, target } = context, node_id = draft.payload.transfer_node_id;
    if (node_id === actionProgress.node_id || node_id === actionProgress.transfer_progress?.node_id
      || actionProgress.node_id !== draft.payload.parent_node_id || actionProgress.action_id !== draft.correlation.action_id) return false;
    const calibration = definition.snapshot.calibrations.SYRINGE, refill = actionProgress.stage === TitrationStage.Refill;
    return matchesTitrationStep(task, draft.changes[0].replacement, draft.payload.now_ms, {
      stage: refill ? TitrationStage.Refill : TitrationStage.Target, refill_stage: refill ? RefillStage.Target : actionProgress.refill_stage,
      dependency_versions: context.dependencies(), transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: target.location,
        selected_steps: "0", confirmed_steps: "0", source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id,
        calibration_version: calibration.version, node_id, pending_unit_id: null } });
  }
}
class RefillMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareRefill> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareRefill]): boolean { return state.refills.matches(state, draft); }
}
class FinalReviewStartMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.BeginFinalReview> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.BeginFinalReview]): boolean {
    const { binding, segment_request_id, final_review_id, now_ms } = draft.payload;
    const saved = state.segments.read(segment_request_id);
    const ready = state.windows.readLatest(binding.task_id);
    if (!saved || !ready || !sameVisionScope(ready.ready.binding, binding)) return false;
    const task = titrationEntity(state.entities, EntityKind.Task, binding.task_id), device = titrationEntity(state.entities, EntityKind.Device, binding.device_id);

    const { actionProgress, settled } = settledVisionBasis({ task, device }, saved);
    const definition = ValidatedTaskDefinition.create(task);
    if (!definition || !sameValue(settled.commit.payload.binding, binding)) return false;
    requireExhaustedBudget({ task, device }, actionProgress, definition);
    const event = settled.receipt.event_id, start = Math.max(now_ms, Date.parse(task.value.updated_at));
    const final_review = { final_review_id, progress_seq: task.value.progress_seq, conclusion: null,
      deadline_at: new Date(start + definition.snapshot.actions.vision_final_review_timeout_ms).toISOString() };
    return draft.payload.settlement_event_id === event && draft.correlation.action_id === actionProgress.action_id
      && draft.correlation.vision_session_id === actionProgress.vision_session_id
      && matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, event, `vision/settlement/${event}/final_review`)
      && matchesTitrationStep(task, draft.changes[0].replacement, start, { stage: TitrationStage.FinalReview, final_review });
  }
}
class FinalReviewResolutionMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.ResolveFinalReview> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.ResolveFinalReview]): boolean {
    const { binding, start_event_id, outcome, pause_id, now_ms } = draft.payload;
    const saved = state.windows.readFinalReview(start_event_id);
    const task = titrationEntity(state.entities, EntityKind.Task, binding.task_id);
    if (!saved) return false;
    if (outcome !== FinalReviewOutcome.Timeout && !latestBinding(state, binding)) return false;
    if (!this.matchesStart(draft, saved.commit.payload.binding)) return false;
    const { review, actionProgress } = unresolvedReview(task, saved, { ...draft.payload, commit_id: draft.commit_id, operation_id: draft.correlation.operation_id });
    if (outcome === FinalReviewOutcome.Completed) {
      const endpoint = { conclusion: TitrationConclusion.Completed, event_id: draft.commit_id, vision_session_id: binding.vision_session_id,
        plan_revision: actionProgress.plan_revision, binding_id: binding.binding_id };
      return pause_id === null && matchesTitrationStep(task, draft.changes[0].replacement, now_ms, { stage: TitrationStage.Residue,
        final_review: { ...review, conclusion: TitrationConclusion.Completed }, endpoint }, TaskStatus.Running, null);
    }
    if (!pause_id) return false;
    const pause = { pause_id, action_id: actionProgress.action_id, reason: PauseReason.BudgetExhausted, locked: false, reconciliation_id: null,
      allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.ReviseBudget],
      required_items: [{ kind: TaskRequirementKind.BudgetRevision, action_id: actionProgress.action_id, plan_revision: actionProgress.plan_revision }] } as const;
    const conclusion = outcome === FinalReviewOutcome.Timeout ? null : TitrationConclusion.NeedsMore;
    return matchesTitrationStep(task, draft.changes[0].replacement, now_ms, { final_review: { ...review, conclusion } }, TaskStatus.Paused, pause);
  }
  private matchesStart(draft: CommitMap[TitrationLifecycleOperation.ResolveFinalReview], original: VisionBinding): boolean {
    const { binding, start_event_id } = draft.payload;
    return sameValue(original, binding) && visionTraceMatches(draft.correlation, binding)
      && matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, start_event_id, `vision/final_review/${start_event_id}/resolve`);
  }
}
class ResidueMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.CheckResidue> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.CheckResidue]): boolean {
    const { endpoint_event_id, device_id, expected_device_version, pause_id, now_ms } = draft.payload;
    const saved = state.windows.readEndpoint(endpoint_event_id);
    const task = titrationEntity(state.entities, EntityKind.Task, draft.correlation.task_id);
    const device = titrationEntity(state.entities, EntityKind.Device, device_id);
    if (!saved || device.version !== expected_device_version) return false;
    const progress = confirmedEndpoint({ task, device }, saved);
    const pause = residuePause(device.value, progress.action_id, pause_id);
    const correlation = { ...saved.commit.correlation, operation_id: draft.correlation.operation_id };
    return now_ms >= Date.parse(task.value.updated_at) && sameValue(draft.correlation, correlation)
      && matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, endpoint_event_id, `vision/endpoint/${endpoint_event_id}/residue`)
      && matchesTitrationStep(task, draft.changes[0].replacement, now_ms,
        { stage: pause ? TitrationStage.Residue : TitrationStage.PostClean }, pause ? TaskStatus.Paused : TaskStatus.Running, pause);
  }
}
class VisionControlMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.RecordVisionControl> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.RecordVisionControl]): boolean {
    const { binding, control, expected_device_version, pause_id, now_ms } = draft.payload;
    const window = state.windows.readLatestWindow(binding.task_id);
    const task = titrationEntity(state.entities, EntityKind.Task, binding.task_id), device = titrationEntity(state.entities, EntityKind.Device, binding.device_id);
    if (!window || !latestBinding(state, binding) || device.version !== expected_device_version) return false;
    const input = { commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, pause_id, now_ms, control };
    const progress = visionControlProgress(task, device, window, input);
    if (!progress || !this.matchesWindow(draft, window.commit.payload.binding)) return false;
    const endpoint = this.endpoint(draft);
    const { pause, stage } = pause_id ? unavailablePause(task, progress, pause_id) : { pause: null, stage: TitrationStage.Residue };
    const refill_request = progress.refill_request && { ...progress.refill_request, phase: RefillRequestPhase.Cancelled };
    return matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, window.receipt.event_id, `vision/control/${binding.binding_id}/${control.request_id}`)
      && matchesTitrationStep(task, draft.changes[0].replacement, now_ms, { stage, endpoint, refill_request, dose_epoch: null, final_review: null },
        pause ? TaskStatus.Paused : TaskStatus.Running, pause);
  }
  private endpoint(draft: CommitMap[TitrationLifecycleOperation.RecordVisionControl]) {
    const { binding } = draft.payload;
    return draft.payload.control.kind === VisionRunControlKind.Completed ? { conclusion: TitrationConclusion.Completed, event_id: draft.commit_id,
      vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision, binding_id: binding.binding_id } : null;
  }
  private matchesWindow(draft: CommitMap[TitrationLifecycleOperation.RecordVisionControl], binding: VisionBinding) {
    return sameValue(draft.payload.binding, binding) && visionTraceMatches(draft.correlation, binding);
  }
}
class DispositionMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.DisposeResidue> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.DisposeResidue]): boolean {
    const { payload, correlation } = draft, endpoint = state.windows.readEndpoint(payload.disposition.endpoint_event_id);
    const task = titrationEntity(state.entities, EntityKind.Task, correlation.task_id), device = titrationEntity(state.entities, EntityKind.Device, payload.device_id);
    if (!endpoint || endpoint.commit.payload.binding.task_id !== correlation.task_id || endpoint.commit.payload.binding.device_id !== payload.device_id
      || endpoint.commit.payload.binding.action_id !== correlation.action_id) return false;
    if (!this.matchesPosition(state, draft, device.value.communication_generation)) return false;
    const progress = verifiedDispositionProgress(task, device, payload, correlation);
    const cleared = draft.changes[1].replacement, event = endpoint.receipt.event_id;
    const inputs = payload.verified_device_state_version === payload.disposition.expected_device_state_version ? [event] : [event, device.value.resources.SYRINGE.position.evidence_ids[0]];
    return sameValue(draft.input_event_ids, inputs) && sameValue(draft.settlement_keys, [`titration/residue/${event}/dispose`])
      && sameValue(cleared, clearedResidueDevice(device, draft.commit_id, nextTitrationIntakeVersion))
      && matchesTitrationStep(task, draft.changes[0].replacement, payload.now_ms,
        { stage: TitrationStage.PostClean, dependency_versions: intakeDependencyVersions(cleared, progress.dependency_versions.sources) }, TaskStatus.Running, null);
  }
  private matchesPosition(state: State, draft: CommitMap[TitrationLifecycleOperation.DisposeResidue], generation: string | null): boolean {
    const { correlation, payload, input_event_ids } = draft, evidence = input_event_ids[1];
    if (!evidence) return payload.verified_device_state_version === payload.disposition.expected_device_state_version;
    return residuePositionMatches(state.facts.get(evidence), correlation, generation, payload.disposition.syringe_position_steps);
  }
}
class CleanCycleMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.ContinuePostClean> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.ContinuePostClean]): boolean {
    const { payload, correlation } = draft;
    const task = titrationEntity(state.entities, EntityKind.Task, correlation.task_id), device = titrationEntity(state.entities, EntityKind.Device, payload.device_id), inventory = titrationEntity(state.entities, EntityKind.Inventory, payload.inventory_id);

    const context = DeliveredPostCleanCycleContext.create({ task, device, inventories: [inventory], now_ms: payload.now_ms });
    const { progress, clean } = context.before;
    return progress.node_id === payload.parent_node_id && clean.node_id === payload.clean_node_id && progress.action_id === correlation.action_id
      && matchesTitrationStep(task, draft.changes[0].replacement, payload.now_ms, { dependency_versions: context.dependencies(),
        clean_progress: { ...clean, cycle_index: clean.cycle_index + 1, stage: CleanStage.IntakeValve } });
  }
}
class CompleteMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Complete> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.Complete]): boolean {
    const { endpoint_event_id, lift_event_id, device_id, now_ms } = draft.payload;
    const endpoint = state.windows.readEndpoint(endpoint_event_id), lift = state.anchors.get(draft.correlation.task_id);
    const task = titrationEntity(state.entities, EntityKind.Task, draft.correlation.task_id), device = titrationEntity(state.entities, EntityKind.Device, device_id);
    if (!endpoint || lift?.receipt.event_id !== lift_event_id) return false;
    const { actionProgress, dependencies, count } = completionBasis({ task, device }, endpoint, lift, now_ms);
    const completed = draft.changes[1].replacement, events = [endpoint_event_id, lift_event_id];
    if (!sameValue(completed, completeDevice(device, actionProgress.action_id, draft.commit_id, count > 0))
      || !sameValue(events, draft.input_event_ids) || !sameValue(draft.correlation, { ...endpoint.commit.correlation, operation_id: draft.correlation.operation_id })) return false;
    const progress = { ...actionProgress, stage: TitrationStage.Done as const, completed: true as const, node_index: actionProgress.node_index + 1,
      dependency_versions: dependencies(completed, actionProgress.dependency_versions.sources) };
    return this.matchesResult(task, draft, events, progress);
  }
  private matchesResult(task: SimulationTaskEntity,
    draft: CommitMap[TitrationLifecycleOperation.Complete], events: string[], progress: CommitMap[TitrationLifecycleOperation.Complete]["payload"]["action_result"]["progress"]) {
    const { now_ms, action_result: result } = draft.payload;
    const updated_at = new Date(now_ms).toISOString(), value = task.value, last = value.action_index + 1 === value.plan.move_list.length;
    return sameValue(result, { schema_version: 1, progress, completed_at: updated_at, evidence_ids: [...events, draft.commit_id] })
      && sameValue(draft.changes[0].replacement.value, { ...value, updated_at, task_version: value.task_version + 1, progress_seq: value.progress_seq + 1,
        action_index: value.action_index + (last ? 0 : 1), status: last ? TaskStatus.Succeeded : TaskStatus.Running,
        progress: last ? progress : null, finished_at: last ? updated_at : null });
  }
}
class UnknownDoseMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PauseUnknownDose> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PauseUnknownDose]): boolean {
    const { segment_request_id, pause_id, now_ms } = draft.payload;
    const segment = state.segments.read(segment_request_id), task = titrationEntity(state.entities, EntityKind.Task, draft.correlation.task_id);
    if (!segment) return false;
    const reserve = segment.reserve.commit, unit = reserve.changes[0].replacement.value.inflight_unit;
    if (!unit) return false;
    const evidence = reservedEffectEvidence(state.facts, reserve.correlation, draft.input_event_ids[0], {
      unit, resources: [DeviceResource.Syringe], snapshot: task.value.snapshot, commit_id: reserve.commit_id, receipt: segment.reserve.receipt,
    });
    if (!evidence) return false;
    const progress = task.value.progress, binding = reserve.payload.binding;
    if (!unknownDoseBasis(task, segment, evidence.saved.fact, now_ms)) return false;
    return visionTraceMatches(draft.correlation, binding)
      && matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, evidence.saved.fact.event_id, `vision/unknown-dose/${reserve.correlation.operation_id}`)
      && matchesPause(task, draft.changes[0].replacement, now_ms, progress, { pause_id, action_id: binding.action_id,
        reason: PauseReason.DeviceUnknown, locked: true, reconciliation_id: null, required_items: [], allowed_operations: [] });
  }
}
class VisionWindowPauseMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PauseVisionWindow> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PauseVisionWindow]): boolean {
    const { task_id } = draft.correlation;
    const { device_id, expected_device_version, pause_id, now_ms } = draft.payload;
    const task = titrationEntity(state.entities, EntityKind.Task, task_id), device = titrationEntity(state.entities, EntityKind.Device, device_id);
    const window = state.windows.readLatestWindow(task_id);
    if (!window || device.version !== expected_device_version) return false;
    const { binding } = window.commit.payload, progress = lostWindowProgress(task, device, window, now_ms);
    if (!progress) return false;
    const stopped = confirmedStop(device), event = window.receipt.event_id;
    return visionTraceMatches(draft.correlation, binding)
      && matchesSingleEvidence(draft.input_event_ids, draft.settlement_keys, event, `vision/loss/${event}`)
      && matchesPause(task, draft.changes[0].replacement, now_ms, { ...progress, dose_epoch: null }, { pause_id, action_id: binding.action_id,
        reconciliation_id: null, allowed_operations: [], required_items: stopped ? [{ kind: TaskRequirementKind.VisionReady, vision_session_id: binding.vision_session_id }] : [],
        ...(stopped ? { locked: false, reason: PauseReason.VisionUnavailable } : { locked: true, reason: PauseReason.DeviceUnknown }) });
  }
}
const matchers: { readonly [O in TitrationLifecycleOperation]: TitrationLifecycleMatcher<O> } = Object.freeze({
  [TitrationLifecycleOperation.Inspect]: new InspectMatcher(), [TitrationLifecycleOperation.PrepareIntake]: new IntakeMatcher(), [TitrationLifecycleOperation.PrepareTarget]: new TargetMatcher(), [TitrationLifecycleOperation.PrepareRefill]: new RefillMatcher(),
  [TitrationLifecycleOperation.BeginFinalReview]: new FinalReviewStartMatcher(),
  [TitrationLifecycleOperation.ResolveFinalReview]: new FinalReviewResolutionMatcher(),
  [TitrationLifecycleOperation.RecordVisionControl]: new VisionControlMatcher(),
  [TitrationLifecycleOperation.CheckResidue]: new ResidueMatcher(),
  [TitrationLifecycleOperation.Complete]: new CompleteMatcher(),
  [TitrationLifecycleOperation.DisposeResidue]: new DispositionMatcher(), [TitrationLifecycleOperation.ContinuePostClean]: new CleanCycleMatcher(),
  [TitrationLifecycleOperation.PauseUnknownDose]: new UnknownDoseMatcher(),
  [TitrationLifecycleOperation.PauseVisionWindow]: new VisionWindowPauseMatcher(),
});
function matches<O extends TitrationLifecycleOperation>(operation: O, state: State, draft: CommitMap[O]): boolean { return matchers[operation].matches(state, draft); }
export function titrationLifecycleMatches(state: State, draft: TitrationLifecycleDraft): boolean {
  try { return matches(draft.payload.operation, state, draft); } catch (error) {
      if (error instanceof TitrationIntakeError || error instanceof TitrationSegmentError || error instanceof TitrationVisionError) return false;
      throw error;
    }
}
