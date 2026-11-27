import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Timestamp, Uuid } from "./common.js";

export enum RuntimeFailureKind { PicoResult = "pico_result", DeviceMonitor = "device_monitor", TaskDriver = "task_driver" }
export enum RuntimeFailureCode {
  BadResult = "BAD_RESULT", UnsupportedOperation = "UNSUPPORTED_OPERATION", AckTimeout = "ACK_TIMEOUT", TerminalTimeout = "TERMINAL_TIMEOUT",
  SyncTimeout = "SYNC_TIMEOUT", Closed = "CLOSED", Unsynced = "UNSYNCED", WriteFault = "WRITE_FAULT", ProtocolError = "PROTOCOL_ERROR",
  RegistrationUnavailable = "registration_unavailable", RegistrationNotDurable = "registration_not_durable",
  TerminalUnavailable = "terminal_unavailable", CommandFailed = "command_failed", ObservationNotDurable = "observation_not_durable",
  StateEvidenceUnavailable = "state_evidence_unavailable", StateNotDurable = "state_not_durable", DeviceNotReady = "device_not_ready",
  InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", InvalidFact = "invalid_fact", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  PreconditionFailed = "precondition_failed", LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
  TypeError = "TypeError", RangeError = "RangeError", SyntaxError = "SyntaxError", UnexpectedError = "unexpected_error",
}
const fields = { first_at: Timestamp, last_at: Timestamp, first_code: Type.Enum(RuntimeFailureCode), last_code: Type.Enum(RuntimeFailureCode), count: PositiveInteger };
const closed = { additionalProperties: false };
export const TaskDriverFailureSchema = Type.Object({ ...fields, kind: Type.Literal(RuntimeFailureKind.TaskDriver), task_id: Uuid }, closed);
export const RuntimeFailureSchema = Type.Union([
  Type.Object({ ...fields, kind: Type.Literal(RuntimeFailureKind.PicoResult), pico_id: PositiveInteger }, closed),
  Type.Object({ ...fields, kind: Type.Literal(RuntimeFailureKind.DeviceMonitor) }, closed),
  TaskDriverFailureSchema,
]);
export type TaskDriverFailure = Static<typeof TaskDriverFailureSchema>;
export type RuntimeFailure = Static<typeof RuntimeFailureSchema>;
