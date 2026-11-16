import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { StartupProgressSchema } from "./action-progress.js";
import { ActionResultSchema } from "./action-decision.js";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum StartupLifecycleOperation { Inspect = "inspect" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const result = closed({ ...ActionResultSchema.properties, progress: StartupProgressSchema.anyOf[1], evidence_ids: Type.Tuple([]) });
const payload = closed({ operation: Type.Literal(StartupLifecycleOperation.Inspect), action_result: Type.Union([result, Type.Null()]),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]),
  changes: Type.Tuple([closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger })]) };
export const StartupInspectionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.StartupLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.StartupLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const StartupInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type StartupInspectionCommit = DeepReadonly<Static<typeof StartupInspectionCommitSchema>>;
