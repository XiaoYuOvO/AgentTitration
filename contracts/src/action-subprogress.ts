import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ProtocolVersion, ReferenceResourceSchema } from "./device.js";

const nullableId = Type.Union([Uuid, Type.Null()]);
const nullableVersion = Type.Union([ProtocolVersion, Type.Null()]);
export const DependencyVersionsSchema = Type.Object({
  device_state_version: nullableVersion,
  resource_versions: Type.Partial(Type.Record(ReferenceResourceSchema, ProtocolVersion, { additionalProperties: false })),
  platform_version: nullableVersion, valve_version: nullableVersion,
  liquid_path_version: Type.Union([PositiveInteger, Type.Null()]),
  sources: Type.Array(Type.Object({
    source_id: Uuid, batch_id: nullableId, source_version: PositiveInteger,
    inventory_id: Uuid, inventory_version: PositiveInteger,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export const CleanStageSchema = Type.Union(([
  "inspect", "lift", "waste", "lower", "intake_valve", "aspirate", "settle",
  "dispense_valve", "parallel_dispense", "lift_after", "done",
] as const).map((stage) => Type.Literal(stage)));
export const CleanStrategySchema = Type.Union([Type.Literal("pre"), Type.Literal("post"), Type.Literal("standalone")]);
export const CleanProgressSchema = Type.Object({
  strategy: CleanStrategySchema, stage: CleanStageSchema,
  cycle_index: NonNegativeInteger, cycle_count: PositiveInteger, waste_id: Uuid,
  deadline_at: Type.Union([Timestamp, Type.Null()]), node_id: Uuid, pending_unit_id: nullableId,
}, { additionalProperties: false });
export const TransferProgressSchema = Type.Object({
  stage: Type.Union((["lift", "move", "lower", "valve", "pump", "lift_after", "done"] as const).map((stage) => Type.Literal(stage))),
  direction: Type.Union([Type.Literal("aspirate"), Type.Literal("dispense")]),
  location: Type.Union([
    Type.Object({ kind: Type.Literal("source"), source_id: Uuid }, { additionalProperties: false }),
    Type.Object({ kind: Type.Literal("target"), tube_id: NonNegativeInteger }, { additionalProperties: false }),
    Type.Object({ kind: Type.Literal("waste"), waste_id: Uuid }, { additionalProperties: false }),
  ]),
  selected_steps: NonNegativeDecimalInteger, confirmed_steps: NonNegativeDecimalInteger,
  source_id: Uuid, batch_id: nullableId, calibration_id: Uuid, calibration_version: PositiveInteger,
  node_id: Uuid, pending_unit_id: nullableId,
}, { additionalProperties: false });
export type DependencyVersions = DeepReadonly<Static<typeof DependencyVersionsSchema>>;
export type CleanProgress = DeepReadonly<Static<typeof CleanProgressSchema>>;
export type TransferProgress = DeepReadonly<Static<typeof TransferProgressSchema>>;
