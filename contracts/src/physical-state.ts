import { Type } from "@sinclair/typebox";
import type { TSchema } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import { PhysicalBasisSchema } from "./inventory.js";

export const PhysicalUnknownReasonSchema = Type.Union(([
  "uninitialized", "operation_unknown", "communication_lost", "recovery_required", "evidence_invalidated", "source_changed",
] as const).map((reason) => Type.Literal(reason)));

export function createPhysicalStateSchema<T extends TSchema>(value: T) {
  const knownEvidence = Type.Array(Uuid, { minItems: 1, uniqueItems: true });
  const candidate = Type.Object({
    value, basis: PhysicalBasisSchema, evidence_ids: knownEvidence, device_state_version: PositiveInteger,
  }, { additionalProperties: false });
  return Type.Union([
    Type.Object({
      knowledge: Type.Literal("known"), value, basis: PhysicalBasisSchema,
      evidence_ids: knownEvidence, device_state_version: PositiveInteger,
      candidate: Type.Null(), unknown_reason: Type.Null(),
    }, { additionalProperties: false }),
    Type.Object({
      knowledge: Type.Literal("unknown"), value: Type.Null(), basis: Type.Null(),
      evidence_ids: Type.Array(Uuid, { uniqueItems: true }), device_state_version: PositiveInteger,
      candidate: Type.Union([candidate, Type.Null()]), unknown_reason: PhysicalUnknownReasonSchema,
    }, { additionalProperties: false }),
  ]);
}
