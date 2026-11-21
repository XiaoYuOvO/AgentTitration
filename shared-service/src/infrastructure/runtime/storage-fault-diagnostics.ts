import { NativeOperation } from "../../../../contracts/src/device.js";
import { ObservationKind, WriteStatus, type DeviceObservation } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { DiagnosticEvidenceKind, DiagnosticView, type DiagnosticEvidence, type StorageDiagnostic } from "../../../../contracts/src/storage-fault-diagnostics.js";
import type { JournalDevicePolicy } from "../device/journal-device-policy.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";

type Unpersisted = ReturnType<JournalDevicePolicy["unpersistedEvidence"]>[number];
const empty = { operation: null, observation_kind: null, result_code: null, target_id: null,
  b1_stop_state: null, b2_stop_state: null, persisted: false } as const;

function summarizeObservation(observation: DeviceObservation): Pick<DiagnosticEvidence, "operation" | "observation_kind" | "result_code" | "b1_stop_state" | "b2_stop_state"> {
  if (observation.kind !== ObservationKind.Terminal) return { ...empty, observation_kind: observation.kind };
  const { result } = observation;
  const payload = result.operation === NativeOperation.Halt && "payload" in result ? result.payload : null;
  return { operation: result.operation, observation_kind: observation.kind, result_code: result.result_code,
    b1_stop_state: payload?.b1_stop_state ?? null, b2_stop_state: payload?.b2_stop_state ?? null };
}
function summarize(row: Unpersisted): DiagnosticEvidence[] {
  if ("command" in row) {
    const { command, operation_id, pico_request_id, communication_generation } = row;
    return [{ ...empty, kind: DiagnosticEvidenceKind.SendIntent, operation_id, pico_request_id, communication_generation,
      operation: command.operation, target_id: command.operation === NativeOperation.Halt ? command.params.target_id : null }];
  }
  if ("observation" in row) {
    const { operation_id, pico_request_id, communication_generation } = row;
    return [{ ...empty, ...summarizeObservation(row.observation), kind: DiagnosticEvidenceKind.Observation,
      operation_id, pico_request_id, communication_generation }];
  }
  if (row.event_type === JournalEventType.SendIntent) return summarize(row.payload);
  if (row.event_type !== JournalEventType.DeviceObservation && row.event_type !== JournalEventType.ProtocolRegistered) return [];
  const { operation_id, pico_request_id, originating_communication_generation: communication_generation } = row.payload;
  const observed = row.event_type === JournalEventType.DeviceObservation;
  return [{ ...empty, ...(observed ? summarizeObservation(row.payload.observation) : {}),
    kind: observed ? DiagnosticEvidenceKind.Observation : DiagnosticEvidenceKind.Registered, operation_id, pico_request_id, communication_generation }];
}

export function storageDiagnostics(view: DiagnosticView, writer?: AuthoritativeJournalStore, policy?: JournalDevicePolicy): StorageDiagnostic {
  const published = writer?.status(), buffer = policy?.status();
  const metrics = { storage_epoch: published?.storage_epoch ?? 1, unpersisted_records: buffer?.unpersisted_records ?? 0,
    unpersisted_bytes: buffer?.unpersisted_bytes ?? 0, dropped_records: buffer?.dropped_records ?? 0 };
  if (view === DiagnosticView.Metrics) return { view, ...metrics };
  const failure = buffer?.fault ?? published?.fault ?? null;
  return { view, ...metrics, fault: summarizeFault(failure, published?.last_durable_boundary ?? null),
    records: policy?.unpersistedEvidence().flatMap(summarize) ?? [] };
}

function summarizeFault(failure: ReturnType<JournalDevicePolicy["status"]>["fault"],
  boundary: ReturnType<AuthoritativeJournalStore["status"]>["last_durable_boundary"]) {
  if (!failure) return null;
  if (failure.status === WriteStatus.Rejected) {
    return { code: failure.code, phase: null, write_outcome: null, attempted_event_id: null, last_durable_boundary: boundary };
  }
  const { code, phase, write_outcome, attempted_event_id, last_durable_boundary } = failure;
  return { code, phase, write_outcome, attempted_event_id, last_durable_boundary };
}
