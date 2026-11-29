import type { TUnion } from "@sinclair/typebox";
import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid, UnixMilliseconds } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ActionResultSchema } from "./action-decision.js";
import { WaterProgressSchema } from "./action-progress.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { TaskEntityChangeSchema } from "./task-commit.js";

export enum WaterLifecycleOperation {
  BeginPreClean = "begin_pre_clean", ContinuePreClean = "continue_pre_clean",
  Prepare = "prepare", PrepareIntake = "prepare_intake", Complete = "complete",
}
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const taskChange = closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema });
const common = { device_id: Uuid, expected_device_version: PositiveInteger, now_ms: UnixMilliseconds };
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]) };
const preparePayload = closed({ ...common, operation: Type.Literal(WaterLifecycleOperation.Prepare), action_result: Type.Null(), parent_node_id: Uuid, transfer_node_id: Uuid });
const intakePayload = closed({ ...preparePayload.properties, operation: Type.Literal(WaterLifecycleOperation.PrepareIntake),
  inventory_id: Uuid, expected_inventory_version: PositiveInteger });
const completePayload = closed({ ...common, operation: Type.Literal(WaterLifecycleOperation.Complete), completion_event_id: Uuid,
  position_operation_id: Uuid, position_commit_id: Uuid,
  action_result: closed({ ...ActionResultSchema.properties, progress: WaterProgressSchema.anyOf[1] }) });
const prepareFields = { ...fields, changes: Type.Tuple([taskChange]) }, completeFields = { ...fields, changes: Type.Tuple([taskChange, deviceChange]) };
const cleanFields = { ...common, action_result: Type.Null(), parent_node_id: Uuid, clean_node_id: Uuid };
const beginCleanPayload = closed({ ...cleanFields, operation: Type.Literal(WaterLifecycleOperation.BeginPreClean) });
const continueCleanPayload = closed({ ...cleanFields, operation: Type.Literal(WaterLifecycleOperation.ContinuePreClean), inventory_id: Uuid, expected_inventory_version: PositiveInteger });
export const WaterBeginPreCleanDraftSchema = closed({ event_type: Type.Literal(JournalEventType.WaterLifecycleCommitted), correlation, ...prepareFields, payload: beginCleanPayload });
export const WaterContinuePreCleanDraftSchema = closed({ event_type: Type.Literal(JournalEventType.WaterLifecycleCommitted), correlation, ...prepareFields, payload: continueCleanPayload });
const beginCleanEnvelope = createJournalRecordSchema(JournalEventType.WaterLifecycleCommitted, closed({ ...beginCleanPayload.properties, ...prepareFields }));
const continueCleanEnvelope = createJournalRecordSchema(JournalEventType.WaterLifecycleCommitted, closed({ ...continueCleanPayload.properties, ...prepareFields }));
export const WaterBeginPreCleanRecordSchema = closed({ ...beginCleanEnvelope.properties, correlation });
export const WaterContinuePreCleanRecordSchema = closed({ ...continueCleanEnvelope.properties, correlation });
export const WaterBatchDraftSchema = closed({ event_type: Type.Literal(JournalEventType.WaterLifecycleCommitted), correlation, ...prepareFields, payload: preparePayload });
export const WaterIntakeDraftSchema = closed({ event_type: Type.Literal(JournalEventType.WaterLifecycleCommitted), correlation, ...prepareFields, payload: intakePayload });
export const WaterCompletionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.WaterLifecycleCommitted), correlation, ...completeFields, payload: completePayload });
const prepareEnvelope = createJournalRecordSchema(JournalEventType.WaterLifecycleCommitted, closed({ ...preparePayload.properties, ...prepareFields }));
const intakeEnvelope = createJournalRecordSchema(JournalEventType.WaterLifecycleCommitted, closed({ ...intakePayload.properties, ...prepareFields }));
const completeEnvelope = createJournalRecordSchema(JournalEventType.WaterLifecycleCommitted, closed({ ...completePayload.properties, ...completeFields }));
export const WaterBatchRecordSchema = closed({ ...prepareEnvelope.properties, correlation });
export const WaterCompletionRecordSchema = closed({ ...completeEnvelope.properties, correlation });
export const WaterIntakeRecordSchema = closed({ ...intakeEnvelope.properties, correlation });
export const WaterLifecycleDraftSchema: TUnion<[typeof WaterBatchDraftSchema, typeof WaterIntakeDraftSchema, typeof WaterCompletionDraftSchema, typeof WaterBeginPreCleanDraftSchema, typeof WaterContinuePreCleanDraftSchema]> =
  Type.Union([WaterBatchDraftSchema, WaterIntakeDraftSchema, WaterCompletionDraftSchema, WaterBeginPreCleanDraftSchema, WaterContinuePreCleanDraftSchema]);
export const WaterLifecycleRecordSchema: TUnion<[typeof WaterBatchRecordSchema, typeof WaterIntakeRecordSchema, typeof WaterCompletionRecordSchema, typeof WaterBeginPreCleanRecordSchema, typeof WaterContinuePreCleanRecordSchema]> =
  Type.Union([WaterBatchRecordSchema, WaterIntakeRecordSchema, WaterCompletionRecordSchema, WaterBeginPreCleanRecordSchema, WaterContinuePreCleanRecordSchema]);
export type WaterBatchDraft = DeepReadonly<Static<typeof WaterBatchDraftSchema>>;
export type WaterCompletionDraft = DeepReadonly<Static<typeof WaterCompletionDraftSchema>>;
export type WaterIntakeDraft = DeepReadonly<Static<typeof WaterIntakeDraftSchema>>;
export type WaterBeginPreCleanDraft = DeepReadonly<Static<typeof WaterBeginPreCleanDraftSchema>>;
export type WaterContinuePreCleanDraft = DeepReadonly<Static<typeof WaterContinuePreCleanDraftSchema>>;
export type WaterLifecycleDraft = WaterBatchDraft | WaterIntakeDraft | WaterCompletionDraft | WaterBeginPreCleanDraft | WaterContinuePreCleanDraft;
