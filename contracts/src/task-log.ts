import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Sha256, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, JournalEventType } from "./journal-schema.js";

export const TaskLogEntrySchema = Type.Object({ schema_version: SchemaVersion, task_id: Uuid, record_seq: PositiveInteger,
  event_id: Uuid, event_type: Type.Enum(JournalEventType), recorded_at: Timestamp, service_instance_id: Uuid,
  segment_id: Uuid, correlation: CorrelationSchema, prev_record_hash: Sha256, record_hash: Sha256 }, { additionalProperties: false });
export type TaskLogEntry = DeepReadonly<Static<typeof TaskLogEntrySchema>>;
