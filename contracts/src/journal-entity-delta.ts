import { Type, type Static } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import { JournalEventType, RegisteredRecordSchema } from "./journal-schema.js";
import { SimulationEntityChangeSchema } from "./simulation-commit.js";

const path = Type.Array(Type.String(), { minItems: 1, maxItems: 64 });
const edit = Type.Union([Type.Tuple([path]), Type.Tuple([path, Type.Unknown()])]);
const delta = Type.Object({
  entity_kind: Type.Union([Type.Literal(EntityKind.Task), Type.Literal(EntityKind.Device)]),
  entity_id: Uuid, expected_version: PositiveInteger, edits: Type.Array(edit),
}, { additionalProperties: false });

const businessEvents = [
  JournalEventType.TaskAccepted, JournalEventType.TaskControlCommitted, JournalEventType.EffectCommitted,
  JournalEventType.FieldHandover, JournalEventType.FieldInitialized, JournalEventType.SimulationInitialized, JournalEventType.SimulationLiquidReset, JournalEventType.RecoveryCommitted,
  JournalEventType.DeviceStateCommitted, JournalEventType.TaskPositionRefreshed, JournalEventType.VisionContextCommitted,
  JournalEventType.BudgetRevisionCommitted, JournalEventType.WaterLifecycleCommitted, JournalEventType.ShakeLifecycleCommitted,
  JournalEventType.AddLifecycleCommitted, JournalEventType.DropwiseLifecycleCommitted, JournalEventType.TitrationLifecycleCommitted,
  JournalEventType.StartupLifecycleCommitted,
] as const;
export const CompactBusinessRecordSchema = Type.Object({
  ...RegisteredRecordSchema.properties,
  event_type: Type.Union(businessEvents.map(event => Type.Literal(event))),
  payload: Type.Object({ commit_id: Uuid, input_event_ids: Type.Array(Uuid), settlement_keys: Type.Array(Type.String()),
    changes: Type.Array(Type.Union([delta, SimulationEntityChangeSchema]), { minItems: 1, contains: delta }) }),
}, { additionalProperties: false });
export type EntityEdit = Static<typeof edit>;
export type BusinessJournalEvent = typeof businessEvents[number];
