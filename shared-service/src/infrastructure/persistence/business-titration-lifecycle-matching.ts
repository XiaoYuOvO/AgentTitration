import { disposeTitrationResidue } from "../../application/tasks/titration/dispose-titration-residue.js";
import { prepareDeliveredPostCleanCycleCommit } from "../../application/tasks/cleaning/delivered-post-clean-cycle.js";
import { TitrationIntakeError } from "../../application/tasks/titration/titration-intake-context.js";
import { TitrationSegmentError } from "../../application/tasks/titration/titration-segment-context.js";
import { TitrationVisionError } from "../../application/actions/titration-vision-context.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationLifecycleDraft } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { prepareTitrationIntakeCommit } from "../../application/tasks/titration/titration-intake-commit.js";
import { prepareTitrationTargetCommit } from "../../application/tasks/titration/titration-target-commit.js";
import { prepareTitrationFinalReview } from "../../application/tasks/titration/prepare-titration-final-review.js";
import { prepareFinalReviewResolution } from "../../application/tasks/core/resolve-titration-final-review.js";
import { recordTitrationVisionControl } from "../../application/tasks/titration/record-titration-vision-control.js";
import { prepareTitrationResidue } from "../../application/tasks/titration/prepare-titration-residue.js";
import { completeTitration } from "../../application/tasks/core/complete-titration.js";
import type { PositionAnchor } from "./business-position-anchor.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { pauseUnknownTitrationDose } from "../../application/tasks/titration/pause-unknown-titration-dose.js";
import { pauseTitrationVisionWindow } from "../../application/tasks/core/pause-titration-vision-window.js";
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
class InspectMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Inspect> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.Inspect]): boolean { return titrationInspectionMatches(state.entities, draft); }
}
class IntakeMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareIntake> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareIntake]): boolean {
    const entities = state.entities, task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`), inventory = entities.get(`inventory/${draft.payload.inventory_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || inventory?.entity_kind !== EntityKind.Inventory
      || device.version !== draft.payload.expected_device_version || inventory.version !== draft.payload.expected_inventory_version) return false;
    const inventories = [...entities.values()].filter(entity => entity.entity_kind === EntityKind.Inventory);
    const expected = prepareTitrationIntakeCommit({ task, device, inventories, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
  }
}
class TargetMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PrepareTarget> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PrepareTarget]): boolean {
    const entities = state.entities, task = entities.get(`task/${draft.changes[0].entity_id}`), device = entities.get(`device/${draft.payload.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== draft.payload.expected_device_version) return false;
    const expected = prepareTitrationTargetCommit({ task, device, now_ms: draft.payload.now_ms }, { commit_id: draft.commit_id,
      operation_id: draft.correlation.operation_id, correlation: draft.correlation, parent_node_id: draft.payload.parent_node_id, transfer_node_id: draft.payload.transfer_node_id });
    return sameValue(expected, draft);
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
    const task = state.entities.get(`task/${binding.task_id}`), device = state.entities.get(`device/${binding.device_id}`);
    if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
    return sameValue(draft, prepareTitrationFinalReview({ task, device }, saved, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, final_review_id, now_ms,
    }));
  }
}
class FinalReviewResolutionMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.ResolveFinalReview> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.ResolveFinalReview]): boolean {
    const { binding, start_event_id, final_review_id, outcome, pause_id, now_ms } = draft.payload;
    const saved = state.windows.readFinalReview(start_event_id);
    const task = state.entities.get(`task/${binding.task_id}`);
    if (!saved || task?.entity_kind !== EntityKind.Task) return false;
    if (outcome !== FinalReviewOutcome.Timeout) {
      const ready = state.windows.readLatest(binding.task_id);
      if (!ready || !sameVisionScope(ready.ready.binding, binding)) return false;
    }
    return sameValue(draft, prepareFinalReviewResolution(task, saved, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, final_review_id, outcome, pause_id, now_ms,
    }));
  }
}
class ResidueMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.CheckResidue> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.CheckResidue]): boolean {
    const { endpoint_event_id, device_id, expected_device_version, pause_id, now_ms } = draft.payload;
    const saved = state.windows.readEndpoint(endpoint_event_id);
    const task = state.entities.get(`task/${draft.correlation.task_id}`);
    const device = state.entities.get(`device/${device_id}`);
    if (!saved || task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== expected_device_version) return false;
    return sameValue(draft, prepareTitrationResidue({ task, device }, saved, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, pause_id, now_ms,
    }));
  }
}
class VisionControlMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.RecordVisionControl> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.RecordVisionControl]): boolean {
    const { binding, control, expected_device_version, pause_id, now_ms } = draft.payload;
    const ready = state.windows.readLatest(binding.task_id), window = state.windows.readLatestWindow(binding.task_id);
    const task = state.entities.get(`task/${binding.task_id}`), device = state.entities.get(`device/${binding.device_id}`);
    if (!ready || !window || !sameVisionScope(ready.ready.binding, binding) || task?.entity_kind !== EntityKind.Task
      || device?.entity_kind !== EntityKind.Device || device.version !== expected_device_version) return false;
    return sameValue(draft, recordTitrationVisionControl(task, device, window, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, pause_id, now_ms, control,
    }));
  }
}
class DispositionMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.DisposeResidue> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.DisposeResidue]): boolean {
    const { payload, correlation } = draft, endpoint = state.windows.readEndpoint(payload.disposition.endpoint_event_id);
    const task = state.entities.get(`task/${correlation.task_id}`), device = state.entities.get(`device/${payload.device_id}`);
    return endpoint?.commit.payload.binding.task_id === correlation.task_id && endpoint.commit.payload.binding.device_id === payload.device_id
      && endpoint.commit.payload.binding.action_id === correlation.action_id && task?.entity_kind === EntityKind.Task && device?.entity_kind === EntityKind.Device
      && this.matchesPosition(state, draft, device.value.communication_generation)
      && sameValue(draft, disposeTitrationResidue(task, device, payload, draft.commit_id, correlation));
  }
  private matchesPosition(state: State, draft: CommitMap[TitrationLifecycleOperation.DisposeResidue], generation: string | null): boolean {
    const { correlation, payload, input_event_ids } = draft, evidence = input_event_ids[1];
    if (!evidence) return payload.verified_device_state_version === payload.disposition.expected_device_state_version;
    const fact = state.facts.get(evidence)?.draft;
    if (fact?.event_type !== JournalEventType.DeviceObservation) return false;
    const { observation } = fact.payload;
    return fact.correlation.task_id === correlation.task_id && fact.correlation.action_id === correlation.action_id
      && fact.correlation.request_id === correlation.request_id && fact.correlation.session_id === correlation.session_id
      && fact.correlation.purpose === correlation.purpose && fact.payload.observed_communication_generation === generation
      && observation.kind === ObservationKind.ResourceState && observation.resource === DeviceResource.Syringe && !observation.state.busy
      && observation.state.ref_kind === ReferenceKind.Manual && observation.state.estimated_steps === payload.disposition.syringe_position_steps;
  }
}
class CleanCycleMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.ContinuePostClean> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.ContinuePostClean]): boolean {
    const { payload, correlation } = draft;
    const task = state.entities.get(`task/${correlation.task_id}`), device = state.entities.get(`device/${payload.device_id}`), inventory = state.entities.get(`inventory/${payload.inventory_id}`);
    return task?.entity_kind === EntityKind.Task && device?.entity_kind === EntityKind.Device && inventory?.entity_kind === EntityKind.Inventory
      && sameValue(draft, prepareDeliveredPostCleanCycleCommit({ task, device, inventories: [inventory], now_ms: payload.now_ms },
        { ...payload, commit_id: draft.commit_id, operation_id: correlation.operation_id, correlation }));
  }
}
class CompleteMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.Complete> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.Complete]): boolean {
    const { endpoint_event_id, lift_event_id, device_id, now_ms } = draft.payload;
    const endpoint = state.windows.readEndpoint(endpoint_event_id), lift = state.anchors.get(draft.correlation.task_id);
    const task = state.entities.get(`task/${draft.correlation.task_id}`), device = state.entities.get(`device/${device_id}`);
    if (!endpoint || lift?.receipt.event_id !== lift_event_id || task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
    return sameValue(draft, completeTitration({ task, device }, endpoint, lift, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, now_ms,
    }));
  }
}
class UnknownDoseMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PauseUnknownDose> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PauseUnknownDose]): boolean {
    const { segment_request_id, pause_id, now_ms } = draft.payload;
    const segment = state.segments.read(segment_request_id), task = state.entities.get(`task/${draft.correlation.task_id}`);
    if (!segment || task?.entity_kind !== EntityKind.Task) return false;
    const reserve = segment.reserve.commit, unit = reserve.changes[0].replacement.value.inflight_unit;
    if (!unit) return false;
    const evidence = reservedEffectEvidence(state.facts, reserve.correlation, draft.input_event_ids[0], {
      unit, resources: [DeviceResource.Syringe], snapshot: task.value.snapshot, commit_id: reserve.commit_id, receipt: segment.reserve.receipt,
    });
    if (!evidence) return false;
    return sameValue(draft, pauseUnknownTitrationDose(task, segment, evidence.saved.fact, {
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id, pause_id, now_ms,
    }));
  }
}
class VisionWindowPauseMatcher extends TitrationLifecycleMatcher<TitrationLifecycleOperation.PauseVisionWindow> {
  override matches(state: State, draft: CommitMap[TitrationLifecycleOperation.PauseVisionWindow]): boolean {
    const { task_id, operation_id } = draft.correlation;
    const { device_id, expected_device_version, pause_id, now_ms } = draft.payload;
    const task = state.entities.get(`task/${task_id}`), device = state.entities.get(`device/${device_id}`);
    const window = state.windows.readLatestWindow(task_id);
    if (!window || task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device || device.version !== expected_device_version) return false;
    return sameValue(draft, pauseTitrationVisionWindow(task, device, window, { commit_id: draft.commit_id, operation_id, pause_id, now_ms }));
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
