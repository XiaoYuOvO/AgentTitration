import { JournalEventType } from "../../../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation, SimulationTitrationSegmentDraftSchema } from "../../../../../contracts/src/simulation-commit.js";
import type {
  SimulationBusinessDraft, SimulationTitrationSegmentDraft, SimulationTitrationSegmentReserveDraft, SimulationTitrationSegmentSettleDraft,
} from "../../../../../contracts/src/simulation-commit.js";
import type { TitrationSegmentIdentity, TitrationSegmentRequest } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePump } from "../../actions/transfer/index.js";
import type { PumpTransition } from "../primitives/index.js";

export type TitrationSegmentDraftInput = Readonly<{ commit_id: string; window_commit_id: string; binding: VisionBinding; request: TitrationSegmentRequest;
  execution_identity: TitrationSegmentIdentity; communication_generation: string; pico_request_id?: number; now_ms: number }>;
const validDraft = createValidator(SimulationTitrationSegmentDraftSchema);
export function segmentCorrelation(input: TitrationSegmentDraftInput) {
  const { request } = input;
  return { task_id: request.task_id, action_id: request.action_id, request_id: request.request_id, vision_session_id: request.vision_session_id,
      logical_operation_id: request.logical_operation_id, unit_id: input.execution_identity.unit_id, operation_id: input.execution_identity.operation_id,
      member_index: 0, communication_generation: input.communication_generation,
      ...(input.pico_request_id === undefined ? {} : { pico_request_id: input.pico_request_id }) };
}
export function titrationSegmentEffectDraft(transition: PumpTransition, input: TitrationSegmentDraftInput): SimulationTitrationSegmentDraft {
  const request = input.request, checked = validDraft({ event_type: JournalEventType.EffectCommitted, commit_id: input.commit_id,
    correlation: segmentCorrelation(input),
    changes: transition.changes, input_event_ids: transition.input_event_ids, settlement_keys: transition.settlement_keys,
    payload: { operation: SimulationEffectOperation.TitrationSegment, phase: transition.phase, action_result: null, request,
      binding: input.binding, window_commit_id: input.window_commit_id, now_ms: input.now_ms } });
  requirePump(checked.valid); return immutableCopy(checked.value);
}
export function isTitrationSegmentEffect(draft: SimulationBusinessDraft): draft is SimulationTitrationSegmentDraft {
  return draft.event_type === JournalEventType.EffectCommitted && draft.payload.operation === SimulationEffectOperation.TitrationSegment;
}
export function isTitrationSegmentNotSent(draft: SimulationBusinessDraft): boolean {
  return isTitrationSegmentEffect(draft) && draft.payload.phase === EffectCommitPhase.Settle && draft.correlation.pico_request_id === undefined;
}
export function isTitrationSegmentReserve(draft: SimulationBusinessDraft): draft is SimulationTitrationSegmentReserveDraft {
  return isTitrationSegmentEffect(draft) && draft.payload.phase === EffectCommitPhase.Reserve;
}
export function isTitrationSegmentSettle(draft: SimulationBusinessDraft): draft is SimulationTitrationSegmentSettleDraft {
  return isTitrationSegmentEffect(draft) && draft.payload.phase === EffectCommitPhase.Settle;
}
