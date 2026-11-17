import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum TitrationLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(TitrationLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, vision_session_id: Uuid, pause_id: Uuid,
  now_ms: RecoveryInputSchema.properties.now_ms });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
export const TitrationInspectionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const TitrationInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type TitrationInspectionCommit = DeepReadonly<Static<typeof TitrationInspectionCommitSchema>>;
const intakePayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationIntakeCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: intakePayload });
const intakeEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...intakePayload.properties, ...fields }));
export const TitrationIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export type TitrationIntakeCommit = DeepReadonly<Static<typeof TitrationIntakeCommitSchema>>;
const targetPayload = closed({ operation: Type.Literal(TitrationLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const TitrationTargetCommitSchema = closed({ event_type: Type.Literal(JournalEventType.TitrationLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.TitrationLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const TitrationTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
export type TitrationTargetCommit = DeepReadonly<Static<typeof TitrationTargetCommitSchema>>;
export const TitrationLifecycleCommitSchema: TUnion<[typeof TitrationInspectionCommitSchema, typeof TitrationIntakeCommitSchema, typeof TitrationTargetCommitSchema]>
  = Type.Union([TitrationInspectionCommitSchema, TitrationIntakeCommitSchema, TitrationTargetCommitSchema]);
export const TitrationLifecycleRecordSchema: TUnion<[typeof TitrationInspectionRecordSchema, typeof TitrationIntakeRecordSchema, typeof TitrationTargetRecordSchema]>
  = Type.Union([TitrationInspectionRecordSchema, TitrationIntakeRecordSchema, TitrationTargetRecordSchema]);
export type TitrationLifecycleCommit = TitrationInspectionCommit | TitrationIntakeCommit | TitrationTargetCommit;
