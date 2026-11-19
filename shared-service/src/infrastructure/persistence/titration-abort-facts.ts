import { NativeOperation } from "../../../../contracts/src/device.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { CorrelationData } from "../../../../contracts/src/journal-schema.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import type { reservedEffectEvidence } from "./reserved-effect-facts.js";

type OriginalEvidence = NonNullable<ReturnType<typeof reservedEffectEvidence>>;

export function titrationAbortEvidence(facts: ReadonlyMap<string, DurableFact>, scope: CorrelationData, eventId: string, original: OriginalEvidence) {
  const observed = facts.get(eventId), { binding } = original;
  if (observed?.draft.event_type !== JournalEventType.DeviceObservation || observed.receipt.record_seq <= original.saved.receipt.record_seq) return;
  const payload = observed.draft.payload;
  if (payload.observation.kind !== ObservationKind.Terminal || payload.observation.result.operation !== NativeOperation.Abort
    || payload.operation_id === binding.operation_id || payload.pico_request_id <= binding.pico_request_id
    || payload.originating_service_instance_id !== binding.service_instance_id
    || payload.originating_communication_generation !== binding.communication_generation
    || payload.observed_communication_generation !== binding.communication_generation) return;
  const correlation = { ...scope, operation_id: payload.operation_id, pico_request_id: payload.pico_request_id };
  const matches = (fact: DurableFact) => fact.service_instance_id === binding.service_instance_id
    && fact.receipt.storage_epoch === original.saved.receipt.storage_epoch && sameValue(fact.draft.correlation, correlation);
  if (!matches(observed)) return;
  const intent = [...facts.values()].find(candidate => {
    if (!matches(candidate) || candidate.draft.event_type !== JournalEventType.SendIntent
      || candidate.receipt.record_seq <= original.registered.record_seq || candidate.receipt.record_seq >= observed.receipt.record_seq) return false;
    const data = candidate.draft.payload;
    return data.operation_id === payload.operation_id && data.communication_generation === binding.communication_generation
      && data.pico_request_id === payload.pico_request_id && data.target_operation_id === binding.operation_id
      && data.command.operation === NativeOperation.Abort && data.command.params.target_id === binding.pico_request_id
      && data.unit_id === null && data.resources.length === 0 && data.member_effects.length === 0 && data.reservation_commit_ids.length === 0
      && sameValue(data.snapshot_refs, original.snapshot_refs);
  });
  if (!intent) return;
  const registered = [...facts.values()].some(candidate => {
    if (!matches(candidate) || candidate.draft.event_type !== JournalEventType.ProtocolRegistered
      || candidate.receipt.record_seq <= intent.receipt.record_seq || candidate.receipt.record_seq >= observed.receipt.record_seq) return false;
    const data = candidate.draft.payload;
    return data.operation_id === payload.operation_id && data.pico_request_id === payload.pico_request_id
      && data.originating_service_instance_id === binding.service_instance_id
      && data.originating_communication_generation === binding.communication_generation && data.observed_communication_generation === binding.communication_generation;
  });
  if (registered) return { fact: { ...payload, event_id: observed.receipt.event_id }, receipt: observed.receipt };
}
