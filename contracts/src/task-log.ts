import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Sha256, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, JournalEventType } from "./journal-schema.js";

export const TaskLogEntrySchema = Type.Object({ schema_version: SchemaVersion, task_id: Uuid, record_seq: PositiveInteger,
  event_id: Uuid, event_type: Type.Enum(JournalEventType), recorded_at: Timestamp, service_instance_id: Uuid,
  segment_id: Uuid, correlation: CorrelationSchema, prev_record_hash: Sha256, record_hash: Sha256 }, { additionalProperties: false });
export type TaskLogEntry = DeepReadonly<Static<typeof TaskLogEntrySchema>>;
const cursor = Type.String({ minLength: 1, maxLength: 4096 });
export const TaskLogsGetInputSchema = Type.Object({ task_id: Uuid, limit: Type.Optional(PositiveInteger), cursor: Type.Optional(cursor) }, { additionalProperties: false });
export const TaskLogsPageSchema = Type.Object({ pruned: Type.Optional(Type.Literal(true)), items: Type.Array(TaskLogEntrySchema), through_record_seq: NonNegativeInteger,
  through_record_hash: Sha256, next_cursor: Type.Union([cursor, Type.Null()]) }, { additionalProperties: false });
export type TaskLogsGetInput = DeepReadonly<Static<typeof TaskLogsGetInputSchema>>;
export type TaskLogsPage = DeepReadonly<Static<typeof TaskLogsPageSchema>>;
