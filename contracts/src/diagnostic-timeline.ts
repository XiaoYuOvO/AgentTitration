import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Timestamp, Uuid } from "./common.js";
import { JournalEventType } from "./journal-schema.js";
import { response } from "./service-http.js";

const closed = { additionalProperties: false };
const text = Type.String({ maxLength: 256 });
const opt = Type.Optional;
export const DiagnosticTimelineRowSchema = Type.Object({
  record_seq: PositiveInteger, event_id: Uuid, event_type: Type.Enum(JournalEventType), recorded_at: Timestamp, service_instance_id: Uuid,
  request_id: opt(Uuid), task_id: opt(Uuid), device_id: opt(Uuid), operation_id: opt(Uuid), generation: opt(Uuid),
  pico_id: opt(PositiveInteger), target_id: opt(PositiveInteger), active_id: opt(PositiveInteger), last_terminal_id: opt(PositiveInteger),
  state_mode: opt(text), operation: opt(text), stage: opt(text), outcome: opt(text), reason: opt(text),
}, closed);
export type DiagnosticTimelineRow = Static<typeof DiagnosticTimelineRowSchema>;
export const DiagnosticTimelineQuerySchema = Type.Object({ cursor: opt(Type.String({ minLength: 1, maxLength: 4096 })) }, closed);
export const DiagnosticTimelinePageSchema = Type.Object({ items: Type.Array(DiagnosticTimelineRowSchema),
  through_record_seq: NonNegativeInteger, through_record_hash: Sha256, first_available_seq: PositiveInteger,
  next_cursor: Type.Union([Type.String({ maxLength: 4096 }), Type.Null()]) }, closed);
export type DiagnosticTimelinePage = Static<typeof DiagnosticTimelinePageSchema>;
export const DiagnosticTimelineResponseSchema = response(DiagnosticTimelinePageSchema);
