import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { ActionResultSchema } from "./action-decision.js";
import { ShakeProgressSchema } from "./action-progress.js";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum ShakeLifecycleOperation { Complete = "complete" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const payload = closed({ operation: Type.Literal(ShakeLifecycleOperation.Complete), device_id: Uuid, expected_device_version: PositiveInteger,
  now_ms: RecoveryInputSchema.properties.now_ms, completion_event_id: Uuid,
  action_result: closed({ ...ActionResultSchema.properties, progress: ShakeProgressSchema.anyOf[1] }) });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]),
  changes: Type.Tuple([closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger })]) };
export const ShakeCompletionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.ShakeLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.ShakeLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const ShakeCompletionRecordSchema = closed({ ...envelope.properties, correlation });
export type ShakeCompletionCommit = DeepReadonly<Static<typeof ShakeCompletionCommitSchema>>;
