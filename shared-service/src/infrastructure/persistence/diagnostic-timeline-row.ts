import type { DiagnosticTimelineRow } from "../../../../contracts/src/diagnostic-timeline.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { Identifier, NativeOperation } from "../../../../contracts/src/device.js";
import type { RecordData } from "./journal-codec.js";

const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const validateIdentifier = createValidator(Identifier);
function diagnosticToken(value: unknown): string | undefined {
  const checked = validateIdentifier(value);
  return checked.valid ? checked.value : undefined;
}
const id = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(v) ? v.toLowerCase() : undefined;
const number = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;

type Fields = Record<string, unknown>;
function identities(record: RecordData, payload: Fields, changes: Fields[], deviceId?: string) {
  const { correlation, event_type } = record;
  const device = changes.find(c => c.entity_kind === EntityKind.Device), task = changes.find(c => c.entity_kind === EntityKind.Task);
  const protocol = [JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation].includes(event_type);
  return {
    request_id: id(correlation.request_id ?? payload.request_id), task_id: id(correlation.task_id ?? task?.entity_id),
    device_id: id(payload.device_id ?? device?.entity_id ?? object(payload.snapshot).device_id ?? (protocol ? deviceId : undefined)),
    operation_id: id(correlation.operation_id ?? payload.operation_id),
    generation: id(payload.originating_communication_generation ?? payload.communication_generation ?? correlation.communication_generation),
    pico_id: number(payload.pico_request_id ?? correlation.pico_request_id),
  };
}
function entityValue(changes: Fields[], kind: EntityKind): Fields {
  return object(object(changes.find(c => c.entity_kind === kind)?.replacement).value);
}
function outcomeOf(operation: string | undefined, detail: Fields, fallback: unknown) {
  if (operation === NativeOperation.Result && detail.phase) {
    return [detail.operation, detail.phase, detail.result_code].map(diagnosticToken).filter(Boolean).join("/");
  }
  return diagnosticToken(fallback);
}
function observationFields(payload: Fields, changes: Fields[]) {
  const command = object(payload.command), observed = object(payload.observation), result = object(observed.result ?? observed.member);
  const details = object(result.payload), state = object(observed.state), device = entityValue(changes, EntityKind.Device);
  const operation = diagnosticToken(command.operation ?? result.operation ?? payload.operation);
  const reasons = [object(details.original_data).reason, details.fault_code, state.fault_code, device.fault_code, result.reason, observed.code];
  const reported = observed.state ? state : details;
  return { operation, target_id: number(object(command.params).target_id ?? details.target_id),
    active_id: number(reported.active_id), last_terminal_id: number(reported.last_terminal_id), state_mode: diagnosticToken(reported.mode),
    stage: diagnosticToken(observed.phase ?? observed.kind),
    outcome: outcomeOf(operation, details, result.result_code ?? state.mode ?? entityValue(changes, EntityKind.Task).status),
    reason: reasons.map(diagnosticToken).find(value => value && value !== "NONE") };
}
export function diagnosticTimelineRow(record: RecordData, deviceId?: string): DiagnosticTimelineRow {
  const { event_type, record_seq, event_id, recorded_at, service_instance_id } = record;
  const payload = object(record.payload), changes = Array.isArray(payload.changes) ? payload.changes.map(object) : [];
  const projection = { ...identities(record, payload, changes, deviceId), ...observationFields(payload, changes) };
  return { record_seq, event_id, event_type, recorded_at, service_instance_id,
    ...Object.fromEntries(Object.entries(projection).filter(([, value]) => value !== undefined)) };
}
