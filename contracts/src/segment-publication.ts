import { Type } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";

export const SegmentPublishedRecordSchema = createJournalRecordSchema(JournalEventType.SegmentPublished, Type.Object({
  previous_segment_id: Uuid, generation_id: Uuid,
}, { additionalProperties: false }));
