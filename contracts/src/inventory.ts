import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, PositiveInteger, Rational, SchemaVersion, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const NonNegativeRationalSchema = Type.Object({
  ...Rational.properties, numerator: NonNegativeDecimalInteger,
}, { additionalProperties: false });
export const PhysicalBasisSchema = Type.Union(
  (["command_derived", "board_reported", "operator_declared", "measured"] as const).map((basis) => Type.Literal(basis)),
);
const batch = Type.Union([Uuid, Type.Null()]);
const deviceVersion = Type.Union([PositiveInteger, Type.Null()]);
const evidence = Type.Array(Uuid, { uniqueItems: true });
const knownEvidence = Type.Array(Uuid, { minItems: 1, uniqueItems: true });
export const InventoryCandidateSchema = Type.Object({
  remaining: NonNegativeRationalSchema, batch_id: batch, basis: PhysicalBasisSchema,
  evidence_ids: knownEvidence, device_state_version: deviceVersion,
}, { additionalProperties: false });
const fields = {
  schema_version: SchemaVersion, mock: Type.Literal(true), source_id: Uuid, batch_id: batch,
  reserved: NonNegativeRationalSchema, device_state_version: deviceVersion,
};
export const SimulationInventorySchema = Type.Union([
  Type.Object({
    ...fields, knowledge: Type.Literal("known"), remaining: NonNegativeRationalSchema,
    basis: PhysicalBasisSchema, evidence_ids: knownEvidence, candidate: Type.Null(), unknown_reason: Type.Null(),
    unresolved_effects: Type.Array(Uuid, { maxItems: 0 }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, knowledge: Type.Literal("unknown"), remaining: Type.Null(), basis: Type.Null(), evidence_ids: evidence,
    candidate: Type.Union([InventoryCandidateSchema, Type.Null()]),
    unknown_reason: Type.Union(([
      "uninitialized", "operation_unknown", "source_changed", "recovery_required", "evidence_invalidated",
    ] as const).map((reason) => Type.Literal(reason))),
    unresolved_effects: Type.Array(Uuid, { uniqueItems: true }),
  }, { additionalProperties: false }),
]);
export const SimulationInventoryEntitySchema = Type.Object({
  entity_kind: Type.Literal("inventory"), entity_id: Uuid, version: PositiveInteger, value: SimulationInventorySchema,
}, { additionalProperties: false });
export type NonNegativeRationalValue = DeepReadonly<Static<typeof NonNegativeRationalSchema>>;
export type InventoryCandidate = DeepReadonly<Static<typeof InventoryCandidateSchema>>;
export type SimulationInventory = DeepReadonly<Static<typeof SimulationInventorySchema>>;
export type SimulationInventoryEntity = DeepReadonly<Static<typeof SimulationInventoryEntitySchema>>;
