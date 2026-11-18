import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { VisionReadySchema } from "./vision-session.js";
import type { VisionReady } from "./vision-session.js";

const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid }, { additionalProperties: false });
const payload = Type.Object({ ready: VisionReadySchema }, { additionalProperties: false });
export const VisionReadyObservationDraftSchema = Type.Object({
  event_type: Type.Literal(JournalEventType.VisionReadyObserved), correlation, payload,
}, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.VisionReadyObserved, payload);
export const VisionReadyObservationRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type VisionReadyObservationDraft = DeepReadonly<Static<typeof VisionReadyObservationDraftSchema>>;
export type SavedVisionReady = Readonly<{ ready: VisionReady; receipt: DurableReceipt }>;
