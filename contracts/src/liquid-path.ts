import { ActionType } from "./plan.js";
import { StateCertainty } from "./physical-state.js";
export enum CleanSkipBasisKind {
  SameSource = "same_source",
  WaterCompleted = "water_completed",
  StandaloneCleanCompleted = "standalone_clean_completed",
}
export enum LiquidPathInvalidationReason {
  OperationUnknown = "operation_unknown",
  ExternalOperation = "external_operation",
  SourceChanged = "source_changed",
  RecoveryRequired = "recovery_required",
  EvidenceInvalidated = "evidence_invalidated",
}
import { Type } from "@sinclair/typebox";
import type { Static, TSchema } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Sha256, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ProtocolVersion } from "./device.js";
import { NonNegativeRationalSchema } from "./inventory.js";
import { createPhysicalStateSchema } from "./physical-state.js";
import { ActionSchema } from "./plan.js";

const nullableId = Type.Union([Uuid, Type.Null()]);
const actionName = Type.Union(ActionSchema.anyOf.map((action) => action.properties.action));
const evidence = Type.Array(Uuid, { uniqueItems: true });
const knownEvidence = Type.Array(Uuid, { minItems: 1, uniqueItems: true });
export const SyringeContentsSchema = createPhysicalStateSchema(Type.Object({
  volume_nl: NonNegativeRationalSchema, source_id: nullableId, batch_id: nullableId,
}, { additionalProperties: false }));
export const ValveOutputSchema = createPhysicalStateSchema(NonNegativeInteger);
const transferTarget = Type.Object({ layout_id: Uuid, layout_version: PositiveInteger, tube_id: NonNegativeInteger, liquid_path_version: PositiveInteger },
  { additionalProperties: false });
export type TransferTarget = DeepReadonly<Static<typeof transferTarget>>;
const valveVersion = Type.Union([ProtocolVersion, Type.Null()]);
const fields = {
  version: PositiveInteger,
  last_source: Type.Union([Type.Object({
    source_id: Uuid, batch_id: nullableId, layout_id: Uuid, layout_version: PositiveInteger,
  }, { additionalProperties: false }), Type.Null()]),
  last_completed_action: Type.Union([Type.Object({
    action: actionName, action_id: Uuid, event_id: Uuid,
  }, { additionalProperties: false }), Type.Object({
    action: Type.Union([Type.Literal(ActionType.Add), Type.Literal(ActionType.Dropwise), Type.Literal(ActionType.Titrate), Type.Literal(ActionType.Water)]),
    action_id: Uuid, event_id: Uuid, target: transferTarget,
  }, { additionalProperties: false }), Type.Null()]),
  skip_basis: Type.Union([
    Type.Object({
      kind: Type.Literal(CleanSkipBasisKind.SameSource), liquid_path_version: PositiveInteger, evidence_ids: knownEvidence,
      source_id: Uuid, batch_id: nullableId, action: actionName,
    }, { additionalProperties: false }),
    Type.Object({
      kind: Type.Literal(CleanSkipBasisKind.WaterCompleted), liquid_path_version: PositiveInteger, evidence_ids: knownEvidence,
      source_id: Type.Null(), batch_id: Type.Null(), action: Type.Literal(ActionType.Water),
    }, { additionalProperties: false }),
    Type.Object({
      kind: Type.Literal(CleanSkipBasisKind.StandaloneCleanCompleted), liquid_path_version: PositiveInteger, evidence_ids: knownEvidence,
      action: Type.Literal(ActionType.Clean), snapshot_hash: Sha256, cycle_count: PositiveInteger,
    }, { additionalProperties: false }),
    Type.Null(),
  ]),
  invalidated_by: Type.Union([Type.Object({
    operation_id: nullableId, event_id: Uuid,
    reason: Type.Union(([
      LiquidPathInvalidationReason.OperationUnknown, LiquidPathInvalidationReason.ExternalOperation, LiquidPathInvalidationReason.SourceChanged, LiquidPathInvalidationReason.RecoveryRequired, LiquidPathInvalidationReason.EvidenceInvalidated,
    ] as const).map((reason) => Type.Literal(reason))),
  }, { additionalProperties: false }), Type.Null()]),
  evidence_ids: evidence,
};
function valve<T extends TSchema>(output: T) {
  return Type.Object({ valve_version: valveVersion, output_us: output }, { additionalProperties: false });
}
export const LiquidPathSchema = Type.Union([
  Type.Object({
    ...fields, knowledge: Type.Literal(StateCertainty.Known), syringe_contents: SyringeContentsSchema.anyOf[0],
    valve: valve(ValveOutputSchema.anyOf[0]),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, knowledge: Type.Literal(StateCertainty.Unknown), syringe_contents: SyringeContentsSchema.anyOf[1],
    valve: valve(ValveOutputSchema),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, knowledge: Type.Literal(StateCertainty.Unknown), syringe_contents: SyringeContentsSchema.anyOf[0],
    valve: valve(ValveOutputSchema.anyOf[1]),
  }, { additionalProperties: false }),
]);
export type SyringeContents = DeepReadonly<Static<typeof SyringeContentsSchema>>;
export type LiquidPath = DeepReadonly<Static<typeof LiquidPathSchema>>;
