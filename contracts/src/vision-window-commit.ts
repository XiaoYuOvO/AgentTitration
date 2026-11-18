import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import type { DurableReceipt } from "./journal.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum VisionContextOperation { OpenWindow = "open_window" }
export const VisionWindowIdentitySchema = Type.Object({ commit_id: Uuid, operation_id: Uuid, dose_epoch: Uuid,
  now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, operation_id: Uuid }, { additionalProperties: false });
const payload = Type.Object({ operation: Type.Literal(VisionContextOperation.OpenWindow), action_result: Type.Null(), binding: VisionBindingSchema,
  ready_event_id: Uuid, dose_epoch: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([Type.String()]),
  changes: Type.Tuple([Type.Object({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }, { additionalProperties: false })]) };
export const VisionWindowCommitSchema = Type.Object({ event_type: Type.Literal(JournalEventType.VisionContextCommitted), correlation, ...fields, payload }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.VisionContextCommitted, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
export const VisionWindowRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type VisionWindowIdentity = DeepReadonly<Static<typeof VisionWindowIdentitySchema>>;
export type VisionWindowCommit = DeepReadonly<Static<typeof VisionWindowCommitSchema>>;
export type SavedVisionWindow = Readonly<{ draft: VisionWindowCommit; receipt: DurableReceipt }>;
export function visionWindowSettlementKey(binding_id: string): string { return `vision/${binding_id}/open_window`; }
