import { FieldHandoverDraftSchema, FieldHandoverRecordSchema } from "./field-handover.js";
import { EntityKind, UnixMilliseconds } from "./common.js";
import { JournalEventType } from "./journal-schema.js";
export enum SimulationOperation {
  Initialize = "initialize",
}
export enum RecoveryOperation {
  Recover = "recover",
}
export enum EffectCommitPhase {
  Reserve = "reserve",
  Settle = "settle",
}
export enum SimulationEffectOperation { Position = "position", PositionAdvance = "position_advance", Valve = "valve", Pump = "pump", IntakePump = "intake_pump", CleanWait = "clean_wait", CleanCycle = "clean_cycle", CleanComplete = "clean_complete", CleanParallelPump = "clean_parallel_pump", TitrationSegment = "titration_segment" }
import { Type } from "@sinclair/typebox";
import type { Static, TArray, TLiteral, TObject, TProperties, TSchema, TUnion } from "@sinclair/typebox";
import { ActionResultSchema } from "./action-decision.js";
import { CleanActionProgressSchema } from "./action-progress.js";
import { NonNegativeInteger, PositiveInteger, Sha256, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { SimulationInventoryEntitySchema } from "./inventory.js";
import { CorrelationSchema, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { SimulationSnapshotSchema } from "./simulation-snapshot.js";
import { SimulationTaskEntitySchema } from "./simulation-task.js";
import { TaskBusinessDraftSchema, TaskBusinessRecordSchema, TaskEntityChangeSchema, TaskCommitOperation } from "./task-commit.js";
import { DeviceStateDraftSchema, DeviceStateRecordSchema } from "./device-state-commit.js";
import { TaskPositionRefreshDraftSchema, TaskPositionRefreshRecordSchema } from "./task-position-refresh.js";
import { WaterLifecycleDraftSchema, WaterLifecycleRecordSchema } from "./water-lifecycle-commit.js";
import { ShakeCompletionDraftSchema, ShakeCompletionRecordSchema } from "./shake-completion-commit.js";
import { AddLifecycleDraftSchema, AddLifecycleRecordSchema } from "./add-lifecycle-commit.js";
import { DropwiseLifecycleDraftSchema, DropwiseLifecycleRecordSchema } from "./dropwise-lifecycle-commit.js";
import { TitrationLifecycleDraftSchema, TitrationLifecycleRecordSchema } from "./titration-lifecycle-commit.js";
import { TitrationBudgetRevisionDraftSchema, TitrationBudgetRevisionRecordSchema } from "./titration-budget-revision.js";
import { StartupLifecycleDraftSchema, StartupLifecycleRecordSchema } from "./startup-lifecycle-commit.js";
import { VisionWindowDraftSchema, VisionWindowRecordSchema } from "./vision-window-commit.js";
import { SimulationLiquidResetDraftSchema, SimulationLiquidResetRecordSchema } from "./simulation-liquid-reset.js";
import { RequestId } from "./device.js";
import { TitrationSegmentRequestSchema } from "./titration-segment.js";
import { VisionBindingSchema } from "./vision-session.js";

const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const deviceChange = closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid,
  expected_version: NonNegativeInteger, replacement: SimulationDeviceEntitySchema });
const inventoryChange = closed({ entity_kind: Type.Literal(EntityKind.Inventory), entity_id: Uuid,
  expected_version: NonNegativeInteger, replacement: SimulationInventoryEntitySchema });
export const SimulationBusinessEntitySchema = Type.Union([SimulationTaskEntitySchema, SimulationDeviceEntitySchema, SimulationInventoryEntitySchema]);
export const SimulationEntityChangeSchema = Type.Union([TaskEntityChangeSchema, deviceChange, inventoryChange]);
const initialDevice = closed({ ...deviceChange.properties, expected_version: Type.Literal(0),
  replacement: closed({ ...SimulationDeviceEntitySchema.properties, version: Type.Literal(1) }) });
const initialInventory = closed({ ...inventoryChange.properties, expected_version: Type.Literal(0),
  replacement: closed({ ...SimulationInventoryEntitySchema.properties, version: Type.Literal(1) }) });
export const SimulationInitializationPayloadSchema = closed({ operation: Type.Literal(SimulationOperation.Initialize), mock: Type.Literal(true),
  initialization_evidence_id: Uuid, snapshot: SimulationSnapshotSchema });
const initialFields = { commit_id: Uuid, input_event_ids: Type.Array(Uuid, { maxItems: 0, uniqueItems: true }),
  settlement_keys: Type.Array(Type.String(), { maxItems: 0, uniqueItems: true }),
  changes: Type.Array(Type.Union([initialDevice, initialInventory]), { minItems: 2 }) };
const initialCorrelation = closed({ ...CorrelationSchema.properties, operation_id: Uuid });
export const SimulationInitializationDraftSchema = closed({ event_type: Type.Literal(JournalEventType.SimulationInitialized),
  correlation: initialCorrelation, ...initialFields, payload: SimulationInitializationPayloadSchema });
const initialEnvelope = createJournalRecordSchema(JournalEventType.SimulationInitialized, closed({ ...SimulationInitializationPayloadSchema.properties, ...initialFields }));
export const SimulationInitializationRecordSchema = closed({ ...initialEnvelope.properties, correlation: initialCorrelation });

const fieldInitialPayload = closed({ ...SimulationInitializationPayloadSchema.properties, mock: Type.Literal(false), snapshot: SimulationSnapshotSchema.anyOf[1] });
const fieldInitialFields = { ...initialFields, changes: Type.Array(Type.Union([initialDevice, initialInventory]), { minItems: 1 }) };
export const FieldInitializationDraftSchema = closed({ event_type: Type.Literal(JournalEventType.FieldInitialized),
  correlation: initialCorrelation, ...fieldInitialFields, payload: fieldInitialPayload });
const fieldInitialEnvelope = createJournalRecordSchema(JournalEventType.FieldInitialized, closed({ ...fieldInitialPayload.properties, ...fieldInitialFields }));
export const FieldInitializationRecordSchema = closed({ ...fieldInitialEnvelope.properties, correlation: initialCorrelation });

const effectCorrelation = closed({ ...CorrelationSchema.properties, task_id: Uuid, action_id: Uuid, unit_id: Uuid, operation_id: Uuid });
const updatedChanges = Type.Tuple([
  closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }),
  closed({ ...deviceChange.properties, expected_version: PositiveInteger }),
  closed({ ...inventoryChange.properties, expected_version: PositiveInteger }),
]);
const effectFields = { commit_id: Uuid,
  settlement_keys: Type.Tuple([Type.String({ minLength: 1, maxLength: 256 })]), changes: updatedChanges };
function effectPayload<const P extends EffectCommitPhase>(phase: P) {
  return closed({ operation: Type.Literal(TaskCommitOperation.Advance), phase: Type.Literal(phase),
    action_result: Type.Union([ActionResultSchema, Type.Null()]) });
}
type EffectFields = typeof effectFields & { input_event_ids: TArray<typeof Uuid> };
type EffectEnvelope<P extends EffectCommitPhase> = ReturnType<typeof createJournalRecordSchema<JournalEventType.EffectCommitted,
  ReturnType<typeof effectPayload<P>>["properties"] & EffectFields>>;
type EffectSchemas<P extends EffectCommitPhase> = {
  draft: TObject<EffectFields & { event_type: TLiteral<JournalEventType.EffectCommitted>; correlation: typeof effectCorrelation; payload: ReturnType<typeof effectPayload<P>> }>;
  record: TObject<Omit<EffectEnvelope<P>["properties"], "correlation"> & { correlation: typeof effectCorrelation }>;
};
function effect<const P extends EffectCommitPhase>(phase: P): EffectSchemas<P> {
  const payload = effectPayload(phase);
  const fields: EffectFields = { ...effectFields, input_event_ids: Type.Array(Uuid,
    phase === EffectCommitPhase.Reserve ? { maxItems: 0, uniqueItems: true } : { minItems: 1, uniqueItems: true }) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: effectCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: effectCorrelation }) };
}
const reserve: ReturnType<typeof effect<EffectCommitPhase.Reserve>> = effect(EffectCommitPhase.Reserve);
const settle: ReturnType<typeof effect<EffectCommitPhase.Settle>> = effect(EffectCommitPhase.Settle);
export const SimulationEffectDraftSchema: TUnion<[typeof reserve.draft, typeof settle.draft]> = Type.Union([reserve.draft, settle.draft]);
export const SimulationEffectRecordSchema: TUnion<[typeof reserve.record, typeof settle.record]> = Type.Union([reserve.record, settle.record]);
const twoEntityChanges = Type.Tuple([updatedChanges.items[0], updatedChanges.items[1]]);
const titrationSegmentCorrelation = closed({ task_id: Uuid, action_id: Uuid, request_id: Uuid, vision_session_id: Uuid,
  logical_operation_id: Uuid, unit_id: Uuid, operation_id: Uuid, member_index: Type.Literal(0),
  communication_generation: Uuid, pico_request_id: Type.Optional(RequestId) });
function titrationSegmentEffect<const P extends EffectCommitPhase.Reserve | EffectCommitPhase.Settle, I extends TSchema>(phase: P, input_event_ids: I) {
  const payload = closed({ operation: Type.Literal(SimulationEffectOperation.TitrationSegment), phase: Type.Literal(phase),
    action_result: Type.Null(), request: TitrationSegmentRequestSchema, binding: VisionBindingSchema,
    window_commit_id: Uuid, now_ms: UnixMilliseconds });
  const fields = { ...effectFields, changes: twoEntityChanges, input_event_ids };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: titrationSegmentCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: titrationSegmentCorrelation }) };
}
const titrationSegmentReserve = titrationSegmentEffect(EffectCommitPhase.Reserve, Type.Tuple([Uuid]));
const titrationSegmentSettle = titrationSegmentEffect(EffectCommitPhase.Settle,
  Type.Union([Type.Tuple([Uuid]), Type.Tuple([Uuid, Uuid], { uniqueItems: true })]));
export const SimulationTitrationSegmentReserveDraftSchema = titrationSegmentReserve.draft;
export const SimulationTitrationSegmentSettleDraftSchema = titrationSegmentSettle.draft;
export const SimulationTitrationSegmentDraftSchema = Type.Union([SimulationTitrationSegmentReserveDraftSchema, SimulationTitrationSegmentSettleDraftSchema]);
export const SimulationTitrationSegmentRecordSchema = Type.Union([titrationSegmentReserve.record, titrationSegmentSettle.record]);
export type SimulationTitrationSegmentReserveDraft = DeepReadonly<Static<typeof SimulationTitrationSegmentReserveDraftSchema>>;
export type SimulationTitrationSegmentSettleDraft = DeepReadonly<Static<typeof SimulationTitrationSegmentSettleDraftSchema>>;
export type SimulationTitrationSegmentDraft = DeepReadonly<Static<typeof SimulationTitrationSegmentDraftSchema>>;
function twoEntityEffect<const O extends SimulationEffectOperation.Position | SimulationEffectOperation.Valve | SimulationEffectOperation.Pump, const P extends EffectCommitPhase>(operation: O, phase: P) {
  const payload = closed({ operation: Type.Literal(operation), phase: Type.Literal(phase),
    action_result: Type.Null(), now_ms: UnixMilliseconds });
  const fields = { ...effectFields, changes: twoEntityChanges,
    input_event_ids: phase === EffectCommitPhase.Reserve ? Type.Tuple([]) : Type.Tuple([Uuid]) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: effectCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: effectCorrelation }) };
}
const positionReserve = twoEntityEffect(SimulationEffectOperation.Position, EffectCommitPhase.Reserve), positionSettle = twoEntityEffect(SimulationEffectOperation.Position, EffectCommitPhase.Settle);
const valveReserve = twoEntityEffect(SimulationEffectOperation.Valve, EffectCommitPhase.Reserve), valveSettle = twoEntityEffect(SimulationEffectOperation.Valve, EffectCommitPhase.Settle);
const pumpReserve = twoEntityEffect(SimulationEffectOperation.Pump, EffectCommitPhase.Reserve), pumpSettle = twoEntityEffect(SimulationEffectOperation.Pump, EffectCommitPhase.Settle);
export const SimulationPumpEffectDraftSchema = Type.Union([pumpReserve.draft, pumpSettle.draft]);
export const SimulationPumpEffectRecordSchema = Type.Union([pumpReserve.record, pumpSettle.record]);
export const SimulationValveEffectDraftSchema = Type.Union([valveReserve.draft, valveSettle.draft]);
export const SimulationValveEffectRecordSchema = Type.Union([valveReserve.record, valveSettle.record]);
export const SimulationPositionEffectDraftSchema = Type.Union([positionReserve.draft, positionSettle.draft]);
export const SimulationPositionEffectRecordSchema = Type.Union([positionReserve.record, positionSettle.record]);
function intakePumpEffect<const P extends EffectCommitPhase>(phase: P) {
  const payload = closed({ operation: Type.Literal(SimulationEffectOperation.IntakePump), phase: Type.Literal(phase),
    action_result: Type.Null(), now_ms: UnixMilliseconds });
  const fields = { ...effectFields, changes: updatedChanges, input_event_ids: phase === EffectCommitPhase.Reserve ? Type.Tuple([]) : Type.Tuple([Uuid]) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: effectCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: effectCorrelation }) };
}
const intakeReserve = intakePumpEffect(EffectCommitPhase.Reserve), intakeSettle = intakePumpEffect(EffectCommitPhase.Settle);
export const SimulationIntakePumpDraftSchema = Type.Union([intakeReserve.draft, intakeSettle.draft]);
export const SimulationIntakePumpRecordSchema = Type.Union([intakeReserve.record, intakeSettle.record]);
function cleanParallelEffect<const P extends EffectCommitPhase>(phase: P) {
  const payload = closed({ operation: Type.Literal(SimulationEffectOperation.CleanParallelPump), phase: Type.Literal(phase),
    action_result: Type.Null(), now_ms: UnixMilliseconds });
  const key = Type.String({ minLength: 1, maxLength: 256 });
  const fields = { commit_id: Uuid, settlement_keys: Type.Tuple([key, key], { uniqueItems: true }), changes: updatedChanges,
    input_event_ids: phase === EffectCommitPhase.Reserve ? Type.Tuple([]) : Type.Tuple([Uuid, Uuid, Uuid], { uniqueItems: true }) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: effectCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: effectCorrelation }) };
}
const parallelReserve = cleanParallelEffect(EffectCommitPhase.Reserve), parallelSettle = cleanParallelEffect(EffectCommitPhase.Settle);
export const SimulationCleanParallelDraftSchema = Type.Union([parallelReserve.draft, parallelSettle.draft]);
export const SimulationCleanParallelRecordSchema = Type.Union([parallelReserve.record, parallelSettle.record]);
export type SimulationCleanParallelDraft = DeepReadonly<Static<typeof SimulationCleanParallelDraftSchema>>;
const positionAdvanceCorrelation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const positionAdvancePayload = closed({ operation: Type.Literal(SimulationEffectOperation.PositionAdvance), phase: Type.Null(), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, now_ms: UnixMilliseconds });
const positionAdvanceFields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([updatedChanges.items[0]]) };
const positionAdvanceWithDevice = { ...positionAdvanceFields, changes: Type.Union([positionAdvanceFields.changes, Type.Tuple([updatedChanges.items[0], updatedChanges.items[1]])]) };
export const SimulationPositionAdvanceDraftSchema = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: positionAdvanceCorrelation,
  ...positionAdvanceWithDevice, payload: positionAdvancePayload });
const positionAdvanceEnvelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...positionAdvancePayload.properties, ...positionAdvanceWithDevice }));
export const SimulationPositionAdvanceRecordSchema = closed({ ...positionAdvanceEnvelope.properties, correlation: positionAdvanceCorrelation });
const cleanWaitPayload = closed({ operation: Type.Literal(SimulationEffectOperation.CleanWait), phase: Type.Null(), action_result: Type.Null(),
  device_id: Uuid, expected_device_version: PositiveInteger, inventory_id: Uuid, expected_inventory_version: PositiveInteger, now_ms: UnixMilliseconds });
export const SimulationCleanWaitDraftSchema = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: positionAdvanceCorrelation,
  ...positionAdvanceFields, payload: cleanWaitPayload });
const cleanWaitEnvelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...cleanWaitPayload.properties, ...positionAdvanceFields }));
export const SimulationCleanWaitRecordSchema = closed({ ...cleanWaitEnvelope.properties, correlation: positionAdvanceCorrelation });
export type SimulationCleanWaitDraft = DeepReadonly<Static<typeof SimulationCleanWaitDraftSchema>>;
const cleanCyclePayload = closed({ ...cleanWaitPayload.properties, operation: Type.Literal(SimulationEffectOperation.CleanCycle) });
const cleanCycleCorrelation = closed(Type.Omit(positionAdvanceCorrelation, ["member_index"]).properties);
export const SimulationCleanCycleDraftSchema = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: cleanCycleCorrelation,
  ...positionAdvanceFields, payload: cleanCyclePayload });
const cleanCycleEnvelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...cleanCyclePayload.properties, ...positionAdvanceFields }));
export const SimulationCleanCycleRecordSchema = closed({ ...cleanCycleEnvelope.properties, correlation: cleanCycleCorrelation });
export type SimulationCleanCycleDraft = DeepReadonly<Static<typeof SimulationCleanCycleDraftSchema>>;
const cleanCompletionPayload = closed({ operation: Type.Literal(SimulationEffectOperation.CleanComplete), phase: Type.Null(),
  action_result: closed({ ...ActionResultSchema.properties, progress: CleanActionProgressSchema.anyOf[1] }), device_id: Uuid,
  expected_device_version: PositiveInteger, now_ms: UnixMilliseconds, completion_event_id: Uuid });
const cleanCompletionFields = { ...positionAdvanceFields, changes: twoEntityChanges };
export const SimulationCleanCompletionDraftSchema = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: cleanCycleCorrelation,
  ...cleanCompletionFields, payload: cleanCompletionPayload });
const cleanCompletionEnvelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...cleanCompletionPayload.properties, ...cleanCompletionFields }));
export const SimulationCleanCompletionRecordSchema = closed({ ...cleanCompletionEnvelope.properties, correlation: cleanCycleCorrelation });
export type SimulationCleanCompletionDraft = DeepReadonly<Static<typeof SimulationCleanCompletionDraftSchema>>;
export const RecoveryPayloadSchema = closed({ operation: Type.Literal(RecoveryOperation.Recover), mock: Type.Boolean(),
  recovery_event_id: Uuid, now_ms: UnixMilliseconds, recovered_at: Timestamp,
  previous_boundary: closed({ record_seq: NonNegativeInteger, record_hash: Sha256 }),
  interrupted_task_ids: Type.Array(Uuid, { uniqueItems: true }), unresolved_operation_ids: Type.Array(Uuid, { uniqueItems: true }) });
const recoveryFields = { commit_id: Uuid, input_event_ids: Type.Array(Uuid, { maxItems: 0 }),
  settlement_keys: Type.Array(Type.String(), { maxItems: 0 }), changes: Type.Array(Type.Union(updatedChanges.items), { minItems: 1 }) };
export const RecoveryDraftSchema = closed({ event_type: Type.Literal(JournalEventType.RecoveryCommitted),
  correlation: initialCorrelation, ...recoveryFields, payload: RecoveryPayloadSchema });
const recoveryEnvelope = createJournalRecordSchema(JournalEventType.RecoveryCommitted, closed({ ...RecoveryPayloadSchema.properties, ...recoveryFields }));
export const RecoveryRecordSchema = closed({ ...recoveryEnvelope.properties, correlation: initialCorrelation });
export type RecoveryDraft = DeepReadonly<Static<typeof RecoveryDraftSchema>>;
export const SimulationBusinessDraftSchema: TUnion<[typeof TaskBusinessDraftSchema, typeof FieldHandoverDraftSchema, typeof FieldInitializationDraftSchema, typeof SimulationInitializationDraftSchema, typeof SimulationEffectDraftSchema, typeof RecoveryDraftSchema, typeof DeviceStateDraftSchema, typeof SimulationPositionEffectDraftSchema, typeof TaskPositionRefreshDraftSchema, typeof SimulationPositionAdvanceDraftSchema, typeof SimulationValveEffectDraftSchema, typeof SimulationPumpEffectDraftSchema, typeof SimulationIntakePumpDraftSchema, typeof WaterLifecycleDraftSchema, typeof AddLifecycleDraftSchema, typeof DropwiseLifecycleDraftSchema, typeof TitrationLifecycleDraftSchema, typeof StartupLifecycleDraftSchema, typeof SimulationLiquidResetDraftSchema, typeof SimulationCleanWaitDraftSchema, typeof SimulationCleanCycleDraftSchema, typeof SimulationCleanCompletionDraftSchema, typeof SimulationCleanParallelDraftSchema, typeof ShakeCompletionDraftSchema, typeof VisionWindowDraftSchema, typeof SimulationTitrationSegmentDraftSchema, typeof TitrationBudgetRevisionDraftSchema]>
  = Type.Union([TaskBusinessDraftSchema, FieldHandoverDraftSchema, FieldInitializationDraftSchema, SimulationInitializationDraftSchema, SimulationEffectDraftSchema, RecoveryDraftSchema, DeviceStateDraftSchema, SimulationPositionEffectDraftSchema, TaskPositionRefreshDraftSchema, SimulationPositionAdvanceDraftSchema, SimulationValveEffectDraftSchema, SimulationPumpEffectDraftSchema, SimulationIntakePumpDraftSchema, WaterLifecycleDraftSchema, AddLifecycleDraftSchema, DropwiseLifecycleDraftSchema, TitrationLifecycleDraftSchema, StartupLifecycleDraftSchema, SimulationLiquidResetDraftSchema, SimulationCleanWaitDraftSchema, SimulationCleanCycleDraftSchema, SimulationCleanCompletionDraftSchema, SimulationCleanParallelDraftSchema, ShakeCompletionDraftSchema, VisionWindowDraftSchema, SimulationTitrationSegmentDraftSchema, TitrationBudgetRevisionDraftSchema]);
export const SimulationBusinessRecordSchema: TUnion<[typeof TaskBusinessRecordSchema, typeof FieldHandoverRecordSchema, typeof FieldInitializationRecordSchema, typeof SimulationInitializationRecordSchema, typeof SimulationEffectRecordSchema, typeof RecoveryRecordSchema, typeof DeviceStateRecordSchema, typeof SimulationPositionEffectRecordSchema, typeof TaskPositionRefreshRecordSchema, typeof SimulationPositionAdvanceRecordSchema, typeof SimulationValveEffectRecordSchema, typeof SimulationPumpEffectRecordSchema, typeof SimulationIntakePumpRecordSchema, typeof WaterLifecycleRecordSchema, typeof AddLifecycleRecordSchema, typeof DropwiseLifecycleRecordSchema, typeof TitrationLifecycleRecordSchema, typeof StartupLifecycleRecordSchema, typeof SimulationLiquidResetRecordSchema, typeof SimulationCleanWaitRecordSchema, typeof SimulationCleanCycleRecordSchema, typeof SimulationCleanCompletionRecordSchema, typeof SimulationCleanParallelRecordSchema, typeof ShakeCompletionRecordSchema, typeof VisionWindowRecordSchema, typeof SimulationTitrationSegmentRecordSchema, typeof TitrationBudgetRevisionRecordSchema]>
  = Type.Union([TaskBusinessRecordSchema, FieldHandoverRecordSchema, FieldInitializationRecordSchema, SimulationInitializationRecordSchema, SimulationEffectRecordSchema, RecoveryRecordSchema, DeviceStateRecordSchema, SimulationPositionEffectRecordSchema, TaskPositionRefreshRecordSchema, SimulationPositionAdvanceRecordSchema, SimulationValveEffectRecordSchema, SimulationPumpEffectRecordSchema, SimulationIntakePumpRecordSchema, WaterLifecycleRecordSchema, AddLifecycleRecordSchema, DropwiseLifecycleRecordSchema, TitrationLifecycleRecordSchema, StartupLifecycleRecordSchema, SimulationLiquidResetRecordSchema, SimulationCleanWaitRecordSchema, SimulationCleanCycleRecordSchema, SimulationCleanCompletionRecordSchema, SimulationCleanParallelRecordSchema, ShakeCompletionRecordSchema, VisionWindowRecordSchema, SimulationTitrationSegmentRecordSchema, TitrationBudgetRevisionRecordSchema]);
export type SimulationBusinessEntity = DeepReadonly<Static<typeof SimulationBusinessEntitySchema>>;
export type SimulationEntityChange = DeepReadonly<Static<typeof SimulationEntityChangeSchema>>;
export type SimulationInitializationDraft = DeepReadonly<Static<typeof SimulationInitializationDraftSchema> | Static<typeof FieldInitializationDraftSchema>>;
export type SimulationEffectDraft = DeepReadonly<Static<typeof SimulationEffectDraftSchema>>;
export type SimulationPositionEffectDraft = DeepReadonly<Static<typeof SimulationPositionEffectDraftSchema>>;
export type SimulationValveEffectDraft = DeepReadonly<Static<typeof SimulationValveEffectDraftSchema>>;
export type SimulationPumpEffectDraft = DeepReadonly<Static<typeof SimulationPumpEffectDraftSchema>>;
export type SimulationIntakePumpDraft = DeepReadonly<Static<typeof SimulationIntakePumpDraftSchema>>;
export type SimulationPositionAdvanceDraft = DeepReadonly<Static<typeof SimulationPositionAdvanceDraftSchema>>;
export type SimulationBusinessDraft = DeepReadonly<Static<typeof SimulationBusinessDraftSchema>>;
export type SimulationBusinessPayload = SimulationBusinessDraft["payload"];

export function singleMemberSettlementKey(operation_id: string, phase: EffectCommitPhase.Reserve | EffectCommitPhase.Settle): string {
  return `${operation_id}/0/${phase}`;
}
