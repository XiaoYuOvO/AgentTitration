import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import { ActionResultSchema } from "./action-decision.js";
import { DropwiseProgressSchema } from "./action-progress.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum DropwiseLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target", FinishBatch = "finish_batch", PrepareNextPortion = "prepare_next_portion", ContinuePostClean = "continue_post_clean", Complete = "complete" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
export const DropwiseInspectionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const DropwiseInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type DropwiseInspectionCommit = DeepReadonly<Static<typeof DropwiseInspectionCommitSchema>>;
const intakePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const DropwiseIntakeCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: intakePayload });
const intakeEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...intakePayload.properties, ...fields }));
export const DropwiseIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export type DropwiseIntakeCommit = DeepReadonly<Static<typeof DropwiseIntakeCommitSchema>>;
const targetPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const DropwiseTargetCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const DropwiseTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
export type DropwiseTargetCommit = DeepReadonly<Static<typeof DropwiseTargetCommitSchema>>;
const batchPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.FinishBatch), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid,
  clean_node_id: Type.Union([Uuid, Type.Null()]), now_ms: RecoveryInputSchema.properties.now_ms });
export const DropwiseBatchFinishCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: batchPayload });
const batchEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...batchPayload.properties, ...fields }));
export const DropwiseBatchFinishRecordSchema = closed({ ...batchEnvelope.properties, correlation });
export type DropwiseBatchFinishCommit = DeepReadonly<Static<typeof DropwiseBatchFinishCommitSchema>>;
const nextPortionPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareNextPortion), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const DropwiseNextPortionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: nextPortionPayload });
const nextPortionEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...nextPortionPayload.properties, ...fields }));
export const DropwiseNextPortionRecordSchema = closed({ ...nextPortionEnvelope.properties, correlation });
export type DropwiseNextPortionCommit = DeepReadonly<Static<typeof DropwiseNextPortionCommitSchema>>;
const cyclePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.ContinuePostClean), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, clean_node_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
export const DropwisePostCleanCycleCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: cyclePayload });
const cycleEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...cyclePayload.properties, ...fields }));
export const DropwisePostCleanCycleRecordSchema = closed({ ...cycleEnvelope.properties, correlation });
export type DropwisePostCleanCycleCommit = DeepReadonly<Static<typeof DropwisePostCleanCycleCommitSchema>>;
const completePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.Complete), device_id: Uuid, expected_device_version: PositiveInteger,
  parent_node_id: Uuid, completion_event_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms,
  action_result: closed({ ...ActionResultSchema.properties, progress: DropwiseProgressSchema.anyOf[1] }) });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const completeFields = { ...fields, changes: Type.Tuple([taskChange, deviceChange]) };
export const DropwiseCompletionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...completeFields, payload: completePayload });
const completeEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const DropwiseCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation });
export type DropwiseCompletionCommit = DeepReadonly<Static<typeof DropwiseCompletionCommitSchema>>;
export const DropwiseLifecycleCommitSchema: TUnion<[typeof DropwiseInspectionCommitSchema, typeof DropwiseIntakeCommitSchema, typeof DropwiseTargetCommitSchema, typeof DropwiseBatchFinishCommitSchema, typeof DropwiseNextPortionCommitSchema, typeof DropwisePostCleanCycleCommitSchema, typeof DropwiseCompletionCommitSchema]>
  = Type.Union([DropwiseInspectionCommitSchema, DropwiseIntakeCommitSchema, DropwiseTargetCommitSchema, DropwiseBatchFinishCommitSchema, DropwiseNextPortionCommitSchema, DropwisePostCleanCycleCommitSchema, DropwiseCompletionCommitSchema]);
export const DropwiseLifecycleRecordSchema: TUnion<[typeof DropwiseInspectionRecordSchema, typeof DropwiseIntakeRecordSchema, typeof DropwiseTargetRecordSchema, typeof DropwiseBatchFinishRecordSchema, typeof DropwiseNextPortionRecordSchema, typeof DropwisePostCleanCycleRecordSchema, typeof DropwiseCompletionRecordSchema]>
  = Type.Union([DropwiseInspectionRecordSchema, DropwiseIntakeRecordSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionRecordSchema]);
export type DropwiseLifecycleCommit = DropwiseInspectionCommit | DropwiseIntakeCommit | DropwiseTargetCommit | DropwiseBatchFinishCommit | DropwiseNextPortionCommit | DropwisePostCleanCycleCommit | DropwiseCompletionCommit;
