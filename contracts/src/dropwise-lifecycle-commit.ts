import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { DropwiseResidueDispositionSchema } from "./titration-residue.js";
import { ClientPurpose, EntityKind, PositiveInteger, Uuid, UnixMilliseconds } from "./common.js";
import { ActionResultSchema } from "./action-decision.js";
import { DropwiseProgressSchema } from "./action-progress.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum DropwiseLifecycleOperation { Inspect = "inspect", PrepareIntake = "prepare_intake", PrepareTarget = "prepare_target", FinishBatch = "finish_batch", PrepareNextPortion = "prepare_next_portion", ContinuePostClean = "continue_post_clean", Complete = "complete", DisposeResidue = "dispose_residue" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const payload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.Inspect), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, pause_id: Uuid, now_ms: UnixMilliseconds });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([taskChange]) };
export const DropwiseInspectionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const DropwiseInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type DropwiseInspectionDraft = DeepReadonly<Static<typeof DropwiseInspectionDraftSchema>>;
const intakePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareIntake), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
export const DropwiseIntakeDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: intakePayload });
const intakeEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...intakePayload.properties, ...fields }));
export const DropwiseIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export type DropwiseIntakeDraft = DeepReadonly<Static<typeof DropwiseIntakeDraftSchema>>;
const targetPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareTarget), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid, now_ms: UnixMilliseconds });
export const DropwiseTargetDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: targetPayload });
const targetEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...targetPayload.properties, ...fields }));
export const DropwiseTargetRecordSchema = closed({ ...targetEnvelope.properties, correlation });
export type DropwiseTargetDraft = DeepReadonly<Static<typeof DropwiseTargetDraftSchema>>;
const batchPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.FinishBatch), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, transfer_node_id: Uuid,
  clean_node_id: Type.Union([Uuid, Type.Null()]), now_ms: UnixMilliseconds });
export const DropwiseBatchFinishDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: batchPayload });
const batchEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...batchPayload.properties, ...fields }));
export const DropwiseBatchFinishRecordSchema = closed({ ...batchEnvelope.properties, correlation });
export type DropwiseBatchFinishDraft = DeepReadonly<Static<typeof DropwiseBatchFinishDraftSchema>>;
const nextPortionPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.PrepareNextPortion), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, now_ms: UnixMilliseconds });
export const DropwiseNextPortionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: nextPortionPayload });
const nextPortionEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...nextPortionPayload.properties, ...fields }));
export const DropwiseNextPortionRecordSchema = closed({ ...nextPortionEnvelope.properties, correlation });
export type DropwiseNextPortionDraft = DeepReadonly<Static<typeof DropwiseNextPortionDraftSchema>>;
const cyclePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.ContinuePostClean), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger,
  parent_node_id: Uuid, clean_node_id: Uuid, now_ms: UnixMilliseconds });
export const DropwisePostCleanCycleDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...fields, payload: cyclePayload });
const cycleEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...cyclePayload.properties, ...fields }));
export const DropwisePostCleanCycleRecordSchema = closed({ ...cycleEnvelope.properties, correlation });
export type DropwisePostCleanCycleDraft = DeepReadonly<Static<typeof DropwisePostCleanCycleDraftSchema>>;
const completePayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.Complete), device_id: Uuid, expected_device_version: PositiveInteger,
  parent_node_id: Uuid, completion_event_id: Uuid, now_ms: UnixMilliseconds,
  action_result: closed({ ...ActionResultSchema.properties, progress: DropwiseProgressSchema.anyOf[1] }) });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const completeFields = { ...fields, changes: Type.Tuple([taskChange, deviceChange]) };
export const DropwiseCompletionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted), correlation, ...completeFields, payload: completePayload });
const completeEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const DropwiseCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation });
export type DropwiseCompletionDraft = DeepReadonly<Static<typeof DropwiseCompletionDraftSchema>>;
const dispositionCorrelation = closed({ purpose: Type.Union([Type.Literal(ClientPurpose.Management), Type.Literal(ClientPurpose.Mcp)]),
  task_id: Uuid, action_id: Uuid, operation_id: Uuid, request_id: Uuid, session_id: Uuid });
const dispositionPayload = closed({ operation: Type.Literal(DropwiseLifecycleOperation.DisposeResidue), action_result: Type.Null(),
  disposition: DropwiseResidueDispositionSchema, verified_device_state_version: PositiveInteger, expected_task_version: PositiveInteger,
  expected_plan_revision: PositiveInteger, pause_id: Uuid, device_id: Uuid, now_ms: UnixMilliseconds });
const dispositionFields = { ...completeFields, input_event_ids: Type.Union([Type.Tuple([]), Type.Tuple([Uuid])]), settlement_keys: Type.Tuple([Type.String()]) };
export const DropwiseDispositionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.DropwiseLifecycleCommitted),
  correlation: dispositionCorrelation, ...dispositionFields, payload: dispositionPayload });
const dispositionEnvelope = createJournalRecordSchema(JournalEventType.DropwiseLifecycleCommitted, closed({ ...dispositionPayload.properties, ...dispositionFields }));
export const DropwiseDispositionRecordSchema = closed({ ...dispositionEnvelope.properties, correlation: dispositionCorrelation });
export type DropwiseDispositionDraft = DeepReadonly<Static<typeof DropwiseDispositionDraftSchema>>;
export const DropwiseLifecycleDraftSchema: TUnion<[typeof DropwiseInspectionDraftSchema, typeof DropwiseIntakeDraftSchema, typeof DropwiseTargetDraftSchema, typeof DropwiseBatchFinishDraftSchema, typeof DropwiseNextPortionDraftSchema, typeof DropwisePostCleanCycleDraftSchema, typeof DropwiseCompletionDraftSchema, typeof DropwiseDispositionDraftSchema]>
  = Type.Union([DropwiseInspectionDraftSchema, DropwiseIntakeDraftSchema, DropwiseTargetDraftSchema, DropwiseBatchFinishDraftSchema, DropwiseNextPortionDraftSchema, DropwisePostCleanCycleDraftSchema, DropwiseCompletionDraftSchema, DropwiseDispositionDraftSchema]);
export const DropwiseLifecycleRecordSchema: TUnion<[typeof DropwiseInspectionRecordSchema, typeof DropwiseIntakeRecordSchema, typeof DropwiseTargetRecordSchema, typeof DropwiseBatchFinishRecordSchema, typeof DropwiseNextPortionRecordSchema, typeof DropwisePostCleanCycleRecordSchema, typeof DropwiseCompletionRecordSchema, typeof DropwiseDispositionRecordSchema]>
  = Type.Union([DropwiseInspectionRecordSchema, DropwiseIntakeRecordSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionRecordSchema, DropwiseDispositionRecordSchema]);
export type DropwiseLifecycleDraft = DropwiseInspectionDraft | DropwiseIntakeDraft | DropwiseTargetDraft | DropwiseBatchFinishDraft | DropwiseNextPortionDraft | DropwisePostCleanCycleDraft | DropwiseCompletionDraft | DropwiseDispositionDraft;
