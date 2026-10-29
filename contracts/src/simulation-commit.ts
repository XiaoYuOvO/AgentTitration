import { EntityKind } from "./common.js";
import { JournalEventType } from "./journal-schema.js";
export enum SimulationOperation {
  Initialize = "initialize",
}
export enum EffectCommitPhase {
  Reserve = "reserve",
  Settle = "settle",
}
import { Type } from "@sinclair/typebox";
import type { Static, TProperties, TUnion } from "@sinclair/typebox";
import { ActionResultSchema } from "./action-decision.js";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { SimulationInventoryEntitySchema } from "./inventory.js";
import { CorrelationSchema, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { SimulationSnapshotSchema } from "./simulation-snapshot.js";
import { SimulationTaskEntitySchema } from "./simulation-task.js";
import { TaskBusinessCommitSchema, TaskBusinessRecordSchema, TaskEntityChangeSchema, TaskCommitOperation } from "./task-commit.js";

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

const effectCorrelation = closed({ ...CorrelationSchema.properties, task_id: Uuid, action_id: Uuid, unit_id: Uuid, operation_id: Uuid });
const updatedChanges = Type.Tuple([
  closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }),
  closed({ ...deviceChange.properties, expected_version: PositiveInteger }),
  closed({ ...inventoryChange.properties, expected_version: PositiveInteger }),
]);
const effectFields = { commit_id: Uuid,
  settlement_keys: Type.Tuple([Type.String({ minLength: 1, maxLength: 256 })]), changes: updatedChanges };
function effect<const P extends EffectCommitPhase.Reserve | EffectCommitPhase.Settle>(phase: P) {
  const payload = closed({ operation: Type.Literal(TaskCommitOperation.Advance), phase: Type.Literal(phase),
    action_result: Type.Union([ActionResultSchema, Type.Null()]) });
  const fields = { ...effectFields, input_event_ids: Type.Array(Uuid,
    phase === EffectCommitPhase.Reserve ? { maxItems: 0, uniqueItems: true } : { minItems: 1, uniqueItems: true }) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.EffectCommitted), correlation: effectCorrelation, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.EffectCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: effectCorrelation }) };
}
const reserve = effect(EffectCommitPhase.Reserve), settle = effect(EffectCommitPhase.Settle);
export const SimulationEffectDraftSchema = Type.Union([reserve.draft, settle.draft]);
export const SimulationEffectRecordSchema = Type.Union([reserve.record, settle.record]);
export const SimulationBusinessCommitSchema: TUnion<[typeof TaskBusinessCommitSchema, typeof SimulationInitializationDraftSchema, typeof SimulationEffectDraftSchema]>
  = Type.Union([TaskBusinessCommitSchema, SimulationInitializationDraftSchema, SimulationEffectDraftSchema]);
export const SimulationBusinessRecordSchema: TUnion<[typeof TaskBusinessRecordSchema, typeof SimulationInitializationRecordSchema, typeof SimulationEffectRecordSchema]>
  = Type.Union([TaskBusinessRecordSchema, SimulationInitializationRecordSchema, SimulationEffectRecordSchema]);
export type SimulationBusinessEntity = DeepReadonly<Static<typeof SimulationBusinessEntitySchema>>;
export type SimulationEntityChange = DeepReadonly<Static<typeof SimulationEntityChangeSchema>>;
export type SimulationInitializationDraft = DeepReadonly<Static<typeof SimulationInitializationDraftSchema>>;
export type SimulationEffectDraft = DeepReadonly<Static<typeof SimulationEffectDraftSchema>>;
export type SimulationBusinessCommit = DeepReadonly<Static<typeof SimulationBusinessCommitSchema>>;
export type SimulationBusinessPayload = SimulationBusinessCommit["payload"];

export function singleMemberSettlementKey(operation_id: string, phase: EffectCommitPhase.Reserve | EffectCommitPhase.Settle): string {
  return `${operation_id}/0/${phase}`;
}
