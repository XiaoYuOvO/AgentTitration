import { DeviceResource } from "../../../../contracts/src/device.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { ObservationKind, type Correlation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";

function sameOperatorRequest(trace: Correlation, correlation: Correlation): boolean {
  return trace.task_id === correlation.task_id && trace.action_id === correlation.action_id && trace.request_id === correlation.request_id
    && trace.session_id === correlation.session_id && trace.purpose === correlation.purpose;
}
export function residuePositionMatches(fact: DurableFact | undefined, correlation: Correlation, generation: string | null, position: number): boolean {
  const draft = fact?.draft;
  if (draft?.event_type !== JournalEventType.DeviceObservation || draft.payload.observed_communication_generation !== generation) return false;
  const { observation } = draft.payload, trace = draft.correlation;
  if (!sameOperatorRequest(trace, correlation)) return false;
  return observation.kind === ObservationKind.ResourceState && observation.resource === DeviceResource.Syringe && !observation.state.busy
    && observation.state.ref_kind === ReferenceKind.Manual && observation.state.estimated_steps === position;
}
