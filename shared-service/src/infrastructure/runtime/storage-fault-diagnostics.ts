import { NativeOperation } from "../../../../contracts/src/device.js";
import { ObservationKind, WriteStatus, type DeviceObservation, type SendIntentPayload } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { DiagnosticEvidenceKind, DiagnosticView, type DiagnosticEvidence, type StorageDiagnostic } from "../../../../contracts/src/storage-fault-diagnostics.js";
import type { JournalDevicePolicy } from "../device/journal-device-policy.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";

type Unpersisted = ReturnType<JournalDevicePolicy["unpersistedEvidence"]>[number];
const empty = { operation: null, observation_kind: null, result_code: null, target_id: null,
  b1_stop_state: null, b2_stop_state: null, persisted: false } as const;

function summarizeObservation(observation: DeviceObservation): Partial<DiagnosticEvidence> {
  if (observation.kind !== ObservationKind.Terminal) return { observation_kind: observation.kind };
  const { result } = observation;
  const common = { operation: result.operation, observation_kind: observation.kind, result_code: result.result_code };
  if (result.operation === NativeOperation.PumpMove) {
    const head = { ...common, effect: result.effect, basis: result.basis };
    if (!("payload" in result)) return head;
    const { requested_steps, sent_steps, board_delta } = result.payload;
    return { ...head, requested_steps, sent_steps, board_delta };
  }
  if (result.operation !== NativeOperation.Abort && result.operation !== NativeOperation.Halt || !("payload" in result)) return common;
  const { target_id, b1_stop_state, b2_stop_state } = result.payload;
  const stopped = { ...common, effect: result.effect, basis: result.basis, target_id, b1_stop_state, b2_stop_state };
  if (result.operation !== NativeOperation.Abort) return stopped;
  const { pump, requested_steps, executed_steps, target_result_code, target_data } = result.payload;
  const counts = "payload" in target_data ? { requested_steps: target_data.payload.requested_steps,
    sent_steps: target_data.payload.sent_steps, board_delta: target_data.payload.board_delta } : undefined;
  return { ...stopped, pump, requested_steps, executed_steps, target_receipt: { result_code: target_result_code,
    effect: target_data.effect, basis: target_data.basis, ...(counts && { counts }) } };
}
function summarizeIntent({ command }: SendIntentPayload): Partial<DiagnosticEvidence> {
  const operation = command.operation;
  if (operation === NativeOperation.PumpMove) return { operation, pump: command.params.pump, requested_steps: command.params.delta_steps };
  if (operation === NativeOperation.Halt || operation === NativeOperation.Abort) return { operation, target_id: command.params.target_id };
  return { operation };
}
function summarize(row: Unpersisted): DiagnosticEvidence[] {
  if ("command" in row) {
    const { operation_id, pico_request_id, communication_generation } = row;
    return [{ ...empty, ...summarizeIntent(row), kind: DiagnosticEvidenceKind.SendIntent, operation_id, pico_request_id, communication_generation }];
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
    return { code: failure.code, phase: failure.phase ?? null, ...(failure.validation_code && { validation_code: failure.validation_code }),
      write_outcome: null, attempted_event_id: null, last_durable_boundary: boundary };
  }
  const { code, phase, write_outcome, attempted_event_id, last_durable_boundary } = failure;
  return { code, phase, write_outcome, attempted_event_id, last_durable_boundary };
}
