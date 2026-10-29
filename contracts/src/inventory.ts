import { EntityKind } from "./common.js";
import { PhysicalKnowledge, PhysicalBasisSchema } from "./physical-state.js";
export { PhysicalBasis, PhysicalBasisSchema } from "./physical-state.js";
export enum InventoryUnknownReason {
  Uninitialized = "uninitialized",
  OperationUnknown = "operation_unknown",
  SourceChanged = "source_changed",
  RecoveryRequired = "recovery_required",
  EvidenceInvalidated = "evidence_invalidated",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, PositiveInteger, Rational, SchemaVersion, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const NonNegativeRationalSchema = Type.Object({
  ...Rational.properties, numerator: NonNegativeDecimalInteger,
}, { additionalProperties: false });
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
    ...fields, knowledge: Type.Literal(PhysicalKnowledge.Known), remaining: NonNegativeRationalSchema,
    basis: PhysicalBasisSchema, evidence_ids: knownEvidence, candidate: Type.Null(), unknown_reason: Type.Null(),
    unresolved_effects: Type.Array(Uuid, { maxItems: 0 }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, knowledge: Type.Literal(PhysicalKnowledge.Unknown), remaining: Type.Null(), basis: Type.Null(), evidence_ids: evidence,
    candidate: Type.Union([InventoryCandidateSchema, Type.Null()]),
    unknown_reason: Type.Union(([
      InventoryUnknownReason.Uninitialized, InventoryUnknownReason.OperationUnknown, InventoryUnknownReason.SourceChanged, InventoryUnknownReason.RecoveryRequired, InventoryUnknownReason.EvidenceInvalidated,
    ] as const).map((reason) => Type.Literal(reason))),
    unresolved_effects: Type.Array(Uuid, { uniqueItems: true }),
  }, { additionalProperties: false }),
]);
export const SimulationInventoryEntitySchema = Type.Object({
  entity_kind: Type.Literal(EntityKind.Inventory), entity_id: Uuid, version: PositiveInteger, value: SimulationInventorySchema,
}, { additionalProperties: false });
export type NonNegativeRationalValue = DeepReadonly<Static<typeof NonNegativeRationalSchema>>;
export type InventoryCandidate = DeepReadonly<Static<typeof InventoryCandidateSchema>>;
export type SimulationInventory = DeepReadonly<Static<typeof SimulationInventorySchema>>;
export type SimulationInventoryEntity = DeepReadonly<Static<typeof SimulationInventoryEntitySchema>>;
