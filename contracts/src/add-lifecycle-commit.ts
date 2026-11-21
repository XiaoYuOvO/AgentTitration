import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid, UnixMilliseconds } from "./common.js";
import { ActionResultSchema } from "./action-decision.js";
import { AddProgressSchema } from "./action-progress.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum AddLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target", FinishBatch = "finish_batch", ContinuePostClean = "continue_post_clean", ContinuePreClean = "continue_pre_clean", Complete = "complete" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(AddLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
const inspectionPayload = closed({ operation: Type.Literal(AddLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, clean_node_id: Uuid, pause_id: Uuid,
  now_ms: UnixMilliseconds });
export const AddInspectionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload: inspectionPayload });
const inspectionEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...inspectionPayload.properties, ...fields }));
export const AddInspectionRecordSchema = closed({ ...inspectionEnvelope.properties, correlation });
export type AddInspectionDraft = DeepReadonly<Static<typeof AddInspectionDraftSchema>>;
export const AddIntakeDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const AddIntakeRecordSchema = closed({ ...envelope.properties, correlation });
export type AddIntakeDraft = DeepReadonly<Static<typeof AddIntakeDraftSchema>>;
const targetPayload = closed({ operation: Type.Literal(AddLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
export const AddTargetDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const AddTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
const batchPayload = closed({ operation: Type.Literal(AddLifecycleOperation.FinishBatch), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid,
  clean_node_id: Type.Union([Uuid, Type.Null()]), now_ms: UnixMilliseconds });
export const AddBatchFinishDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload: batchPayload });
const batchEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...batchPayload.properties, ...fields }));
export const AddBatchFinishRecordSchema = closed({ ...batchEnvelope.properties, correlation });
export type AddBatchFinishDraft = DeepReadonly<Static<typeof AddBatchFinishDraftSchema>>;
const cyclePayload = closed({ operation: Type.Literal(AddLifecycleOperation.ContinuePostClean), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, clean_node_id: Uuid, now_ms: UnixMilliseconds });
export const AddPostCleanCycleDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload: cyclePayload });
const cycleEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...cyclePayload.properties, ...fields }));
export const AddPostCleanCycleRecordSchema = closed({ ...cycleEnvelope.properties, correlation });
export type AddPostCleanCycleDraft = DeepReadonly<Static<typeof AddPostCleanCycleDraftSchema>>;
const preCyclePayload = closed({ ...cyclePayload.properties, operation: Type.Literal(AddLifecycleOperation.ContinuePreClean) });
export const AddPreCleanCycleDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...fields, payload: preCyclePayload });
const preCycleEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...preCyclePayload.properties, ...fields }));
export const AddPreCleanCycleRecordSchema = closed({ ...preCycleEnvelope.properties, correlation });
export type AddPreCleanCycleDraft = DeepReadonly<Static<typeof AddPreCleanCycleDraftSchema>>;
const completePayload = closed({ operation: Type.Literal(AddLifecycleOperation.Complete), device_id: Uuid, expected_device_version: PositiveInteger,
  parent_node_id: Uuid, completion_event_id: Uuid, now_ms: UnixMilliseconds,
  action_result: closed({ ...ActionResultSchema.properties, progress: AddProgressSchema.anyOf[1] }) });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const completeFields = { ...fields, changes: Type.Tuple([taskChange, deviceChange]) };
export const AddCompletionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.AddLifecycleCommitted), correlation, ...completeFields, payload: completePayload });
const completeEnvelope = createJournalRecordSchema(JournalEventType.AddLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const AddCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation });
export type AddCompletionDraft = DeepReadonly<Static<typeof AddCompletionDraftSchema>>;
export const AddLifecycleDraftSchema: TUnion<[typeof AddInspectionDraftSchema, typeof AddIntakeDraftSchema, typeof AddTargetDraftSchema, typeof AddBatchFinishDraftSchema, typeof AddPostCleanCycleDraftSchema, typeof AddCompletionDraftSchema, typeof AddPreCleanCycleDraftSchema]>
  = Type.Union([AddInspectionDraftSchema, AddIntakeDraftSchema, AddTargetDraftSchema, AddBatchFinishDraftSchema, AddPostCleanCycleDraftSchema, AddCompletionDraftSchema, AddPreCleanCycleDraftSchema]);
export const AddLifecycleRecordSchema: TUnion<[typeof AddInspectionRecordSchema, typeof AddIntakeRecordSchema, typeof AddTargetRecordSchema, typeof AddBatchFinishRecordSchema, typeof AddPostCleanCycleRecordSchema, typeof AddCompletionRecordSchema, typeof AddPreCleanCycleRecordSchema]>
  = Type.Union([AddInspectionRecordSchema, AddIntakeRecordSchema, AddTargetRecordSchema, AddBatchFinishRecordSchema, AddPostCleanCycleRecordSchema, AddCompletionRecordSchema, AddPreCleanCycleRecordSchema]);
export type AddTargetDraft = DeepReadonly<Static<typeof AddTargetDraftSchema>>;
export type AddLifecycleDraft = AddInspectionDraft | AddIntakeDraft | AddTargetDraft | AddBatchFinishDraft | AddPostCleanCycleDraft | AddCompletionDraft | AddPreCleanCycleDraft;
