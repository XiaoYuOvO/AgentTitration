import { DeviceStatePreparationError } from "../../application/device/prepare-device-state.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStateObservation } from "../../../../contracts/src/device-state-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationDevice } from "../../../../contracts/src/simulation-device.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { deviceStateCommandMatches } from "../../application/device/prepare-device-state.js";
import { prepareDeviceStateOperation } from "../../application/device/prepare-device-state-operation.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

const validateEvidence = createValidator(DeviceStateEvidenceSchema);
function bound(fact: DurableFact, draft: DeviceStateDraft): boolean {
  const { correlation } = fact.draft, identity = draft.correlation;
  return fact.service_instance_id === draft.payload.service_instance_id && correlation.operation_id === identity.operation_id
    && correlation.communication_generation === identity.communication_generation && correlation.pico_request_id === identity.pico_request_id;
}
function queryMatches(facts: ReadonlyMap<string, DurableFact>, observed: DurableFact, draft: DeviceStateDraft, observation: DeviceStateObservation, current: SimulationDevice): boolean {
  const intent = [...facts.values()].find(candidate => {
    if (candidate.draft.event_type !== JournalEventType.SendIntent || !bound(candidate, draft)) return false;
    const input = candidate.draft.payload;
    return input.operation_id === draft.correlation.operation_id && input.communication_generation === draft.payload.communication_generation
      && input.pico_request_id === draft.correlation.pico_request_id && deviceStateCommandMatches(input.command, observation, current)
      && candidate.receipt.record_seq < observed.receipt.record_seq;
  });
  if (!intent) return false;
  return [...facts.values()].some(candidate => candidate.draft.event_type === JournalEventType.ProtocolRegistered && bound(candidate, draft)
    && candidate.draft.payload.operation_id === draft.correlation.operation_id
    && candidate.draft.payload.originating_service_instance_id === draft.payload.service_instance_id
    && candidate.draft.payload.originating_communication_generation === draft.payload.communication_generation
    && candidate.draft.payload.observed_communication_generation === draft.payload.communication_generation
    && candidate.draft.payload.pico_request_id === draft.correlation.pico_request_id
    && candidate.receipt.record_seq > intent.receipt.record_seq && candidate.receipt.record_seq < observed.receipt.record_seq);
}
export function deviceStateMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: DeviceStateDraft): boolean {
  const device = entities.get(`device/${draft.changes[0].entity_id}`), fact = facts.get(draft.input_event_ids[0]);
  if (device?.entity_kind !== EntityKind.Device || !fact || fact.draft.event_type !== JournalEventType.DeviceObservation || !bound(fact, draft)) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null)) return false;
  const evidence = validateEvidence({ event_id: fact.receipt.event_id, fact: fact.draft.payload });
  if (!evidence.valid || evidence.value.fact.originating_service_instance_id !== draft.payload.service_instance_id
    || !queryMatches(facts, fact, draft, evidence.value.fact.observation, device.value)) return false;
  try { return sameValue(draft, prepareDeviceStateOperation(draft.payload.operation, { device, evidence: evidence.value, commit_id: draft.commit_id })); }
  catch (error) {
    if (error instanceof DeviceStatePreparationError) return false;
    throw error;
  }
}
