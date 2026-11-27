export enum TransferStage {
  Lift = "lift",
  Move = "move",
  Lower = "lower",
  Valve = "valve",
  Pump = "pump",
  PostLift = "lift_after",
  Done = "done",
}
export enum TransferDirection {
  Aspirate = "aspirate",
  Dispense = "dispense",
}
export enum TransferLocationKind {
  Source = "source",
  Target = "target",
  Waste = "waste",
}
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
export enum CleanStage {
  Inspect = "inspect",
  Lift = "lift",
  Waste = "waste",
  Lower = "lower",
  IntakeValve = "intake_valve",
  Aspirate = "aspirate",
  Settle = "settle",
  DispenseValve = "dispense_valve",
  ParallelDispense = "parallel_dispense",
  PostLift = "lift_after",
  Done = "done",
}
export const CleanStageSchema = Type.Enum(CleanStage);
export enum CleanStrategy {
  Pre = "pre",
  Post = "post",
  Standalone = "standalone",
}
export const CleanStrategySchema = Type.Enum(CleanStrategy);
export const CleanProgressSchema = Type.Object({
  strategy: CleanStrategySchema, stage: CleanStageSchema,
  residue_steps: Type.Optional(PositiveInteger), cycle_index: NonNegativeInteger, cycle_count: PositiveInteger, waste_id: Uuid,
  deadline_at: Type.Union([Timestamp, Type.Null()]), node_id: Uuid, pending_unit_id: nullableId,
}, { additionalProperties: false });
export function residuePassSteps(clean: { cycle_index: number; residue_steps?: number }): number | undefined {
  return clean.cycle_index === 0 ? clean.residue_steps : undefined;
}
export const TransferProgressSchema = Type.Object({
  stage: Type.Enum(TransferStage),
  direction: Type.Enum(TransferDirection),
  location: Type.Union([
    Type.Object({ kind: Type.Literal(TransferLocationKind.Source), source_id: Uuid }, { additionalProperties: false }),
    Type.Object({ kind: Type.Literal(TransferLocationKind.Target), tube_id: NonNegativeInteger }, { additionalProperties: false }),
    Type.Object({ kind: Type.Literal(TransferLocationKind.Waste), waste_id: Uuid }, { additionalProperties: false }),
  ]),
  selected_steps: NonNegativeDecimalInteger, confirmed_steps: NonNegativeDecimalInteger,
  source_id: Uuid, batch_id: nullableId, calibration_id: Uuid, calibration_version: PositiveInteger,
  node_id: Uuid, pending_unit_id: nullableId,
}, { additionalProperties: false });
export type TransferPositionRequest =
  | Readonly<{ kind: TransferLocationKind.Source; source_id: string; depth_z?: number; immersion_mm?: number }>
  | Readonly<{ kind: TransferLocationKind.Target; tube_id: number }>
  | Readonly<{ kind: TransferLocationKind.Waste; waste_id: string }>;
export type DependencyVersions = DeepReadonly<Static<typeof DependencyVersionsSchema>>;
export type CleanProgress = DeepReadonly<Static<typeof CleanProgressSchema>>;
export type TransferProgress = DeepReadonly<Static<typeof TransferProgressSchema>>;
