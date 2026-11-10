export enum PhysicalKnowledge {
  Known = "known",
  Unknown = "unknown",
}
import { Type } from "@sinclair/typebox";
import type { TSchema } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
export enum PhysicalBasis {
  CommandDerived = "command_derived",
  BoardReported = "board_reported",
  OperatorDeclared = "operator_declared",
  Measured = "measured",
  SimulationDeclared = "simulation_declared",
}
export const PhysicalBasisSchema = Type.Enum(PhysicalBasis);

export enum PhysicalUnknownReason {
  Uninitialized = "uninitialized",
  OperationUnknown = "operation_unknown",
  CommunicationLost = "communication_lost",
  RecoveryRequired = "recovery_required",
  EvidenceInvalidated = "evidence_invalidated",
  SourceChanged = "source_changed",
}
export const PhysicalUnknownReasonSchema = Type.Enum(PhysicalUnknownReason);

export function createPhysicalStateSchema<T extends TSchema>(value: T) {
  const knownEvidence = Type.Array(Uuid, { minItems: 1, uniqueItems: true });
  const candidate = Type.Object({
    value, basis: PhysicalBasisSchema, evidence_ids: knownEvidence, device_state_version: PositiveInteger,
  }, { additionalProperties: false });
  return Type.Union([
    Type.Object({
      knowledge: Type.Literal(PhysicalKnowledge.Known), value, basis: PhysicalBasisSchema,
      evidence_ids: knownEvidence, device_state_version: PositiveInteger,
      candidate: Type.Null(), unknown_reason: Type.Null(),
    }, { additionalProperties: false }),
    Type.Object({
      knowledge: Type.Literal(PhysicalKnowledge.Unknown), value: Type.Null(), basis: Type.Null(),
      evidence_ids: Type.Array(Uuid, { uniqueItems: true }), device_state_version: PositiveInteger,
      candidate: Type.Union([candidate, Type.Null()]), unknown_reason: PhysicalUnknownReasonSchema,
    }, { additionalProperties: false }),
  ]);
}
