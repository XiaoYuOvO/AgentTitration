import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { JournalEventType, createJournalRecordSchema } from "./journal-schema.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";

export enum SimulationLiquidOperation { ResetLiquidPath = "reset_liquid_path" }
const payload = Type.Object({ operation: Type.Literal(SimulationLiquidOperation.ResetLiquidPath), mock: Type.Literal(true),
  device_id: Uuid, service_instance_id: Uuid, communication_generation: Uuid, reset_event_id: Uuid }, { additionalProperties: false });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([
  Type.Object({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema }, { additionalProperties: false }),
]) };
const correlation = Type.Object({ operation_id: Uuid, communication_generation: Uuid }, { additionalProperties: false });
export const SimulationLiquidResetDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.SimulationLiquidReset),
  correlation, ...fields, payload }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.SimulationLiquidReset, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
export const SimulationLiquidResetRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type SimulationLiquidResetDraft = DeepReadonly<Static<typeof SimulationLiquidResetDraftSchema>>;
