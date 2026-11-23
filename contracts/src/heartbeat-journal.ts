import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Timestamp, Uuid } from "./common.js";
import { ProtocolVersion, RequestId } from "./device.js";
import { DeviceObservationSchema } from "./device-observation.js";
import { JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import type { DeviceObservation } from "./journal.js";

export enum HeartbeatFailureReason {
  RegistrationFailed = "registration_failed",
  TerminalUnavailable = "terminal_unavailable",
  CommandFailed = "command_failed",
  GenerationChanged = "generation_changed",
}

const closed = { additionalProperties: false } as const;
const frames = Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 8 });
const sample = Type.Object({ operation_id: Uuid, completed_at: Timestamp, duration_ms: NonNegativeInteger, frames }, closed);
export const HeartbeatWindowSchema = Type.Object({
  communication_generation: Uuid, state_version: ProtocolVersion, first_request_id: RequestId, last_request_id: RequestId,
  first_at: Timestamp, last_at: Timestamp, count: PositiveInteger, max_gap_ms: NonNegativeInteger, min_duration_ms: NonNegativeInteger,
  max_duration_ms: NonNegativeInteger, min_remaining_ms: NonNegativeInteger, samples: Type.Array(sample, { minItems: 1, maxItems: 60 }),
}, closed);
export const HeartbeatFailureSchema = Type.Object({
  operation_id: Uuid, communication_generation: Type.Union([Uuid, Type.Null()]), pico_request_id: Type.Union([RequestId, Type.Null()]),
  registered: Type.Boolean(), reason: Type.Enum(HeartbeatFailureReason), detail: Type.String(), last_success_at: Type.Union([Timestamp, Type.Null()]), frames,
  observations: Type.Array(Type.Object({ observed_at: Timestamp, observation: DeviceObservationSchema }, closed), { maxItems: 16 }),
}, closed);
export const HeartbeatWindowRecordSchema = createJournalRecordSchema(JournalEventType.HeartbeatWindow, HeartbeatWindowSchema);
export const HeartbeatFailureRecordSchema = createJournalRecordSchema(JournalEventType.HeartbeatFailure, HeartbeatFailureSchema);
export type HeartbeatWindow = Static<typeof HeartbeatWindowSchema>;
export type HeartbeatFailure = Omit<Static<typeof HeartbeatFailureSchema>, "observations"> & { observations: readonly { observed_at: string; observation: DeviceObservation }[] };
