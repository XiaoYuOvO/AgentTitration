import { DeviceStatePreparationError } from "../../application/device/prepare-device-state.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { DeviceStateOperation, DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStateEvidence, DeviceStateObservation } from "../../../../contracts/src/device-state-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { SimulationDevice, SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { deviceStateCommandMatches } from "../../application/device/prepare-device-state.js";
import { deviceObservationProjection } from "../../application/device/prepare-device-state-operation.js";
import { matchesFieldChanges, sameValue } from "../../domain/collections.js";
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
function observedEvidence(fact: DurableFact, draft: DeviceStateDraft): DeviceStateEvidence | null {
  const evidence = validateEvidence({ event_id: fact.receipt.event_id, fact: fact.draft.payload });
  if (!evidence.valid || evidence.value.fact.originating_service_instance_id !== draft.payload.service_instance_id) return null;
  const { operation_id, observed_communication_generation, pico_request_id } = evidence.value.fact;
  if (draft.input_event_ids[0] !== fact.receipt.event_id || draft.payload.communication_generation !== observed_communication_generation) return null;
  return sameValue(draft.correlation, { operation_id, communication_generation: observed_communication_generation, pico_request_id }) ? evidence.value : null;
}
function projectedStateMatches(device: SimulationDeviceEntity, evidence: DeviceStateEvidence, draft: DeviceStateDraft): boolean {
  const { changes, resource } = deviceObservationProjection(draft.payload.operation, { device, evidence, commit_id: draft.commit_id });
  return draft.payload.resource === resource && matchesFieldChanges(device.value, draft.changes[0].replacement.value, changes);
}
function observedFact(facts: ReadonlyMap<string, DurableFact>, draft: DeviceStateDraft) {
  const fact = facts.get(draft.input_event_ids[0]);
  return fact?.draft.event_type === JournalEventType.DeviceObservation && bound(fact, draft) ? fact : null;
}
export function deviceStateMatches(entities: ReadonlyMap<string, SimulationBusinessEntity>, facts: ReadonlyMap<string, DurableFact>, draft: DeviceStateDraft): boolean {
  const device = entities.get(`device/${draft.changes[0].entity_id}`), fact = observedFact(facts, draft);
  if (device?.entity_kind !== EntityKind.Device || device.value.mock !== draft.payload.mock || !fact) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && entity.value.inflight_unit !== null
    && !(draft.payload.operation === DeviceStateOperation.ReconciliationConnect && entity.value.status === TaskStatus.Interrupted))) return false;
  const evidence = observedEvidence(fact, draft);
  if (!evidence || !queryMatches(facts, fact, draft, evidence.fact.observation, device.value)) return false;
  try {
    return projectedStateMatches(device, evidence, draft);
  } catch (error) {
    if (error instanceof DeviceStatePreparationError) return false;
    throw error;
  }
}
