export enum ConcentrationUnit {
  MolL = "mol/L",
  MmolL = "mmol/L",
  MolMl = "mol/mL",
  GL = "g/L",
  MgMl = "mg/mL",
  PercentMass = "percent_mass",
  PercentVolume = "percent_volume",
  PercentMassVolume = "percent_mass_volume",
}
import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Uuid, type DeepReadonly } from "./common.js";
import { VisionModelSnapshotSchema, VisionProjectSnapshotSchema } from "./vision-project.js";

const Concentration = Type.Union([
  Type.Object({
    value: Type.Number({ minimum: 0 }),
    unit: Type.Union([
      Type.Literal(ConcentrationUnit.MolL), Type.Literal(ConcentrationUnit.MmolL), Type.Literal(ConcentrationUnit.MolMl),
      Type.Literal(ConcentrationUnit.GL), Type.Literal(ConcentrationUnit.MgMl),
    ]),
  }, { additionalProperties: false }),
  Type.Object({
    value: Type.Number({ minimum: 0, maximum: 100 }),
    unit: Type.Union([
      Type.Literal(ConcentrationUnit.PercentMass), Type.Literal(ConcentrationUnit.PercentVolume), Type.Literal(ConcentrationUnit.PercentMassVolume),
    ]),
  }, { additionalProperties: false }),
  Type.Null(),
]);

export const BatchConcentrationSnapshotSchema = Type.Object({
  schema_version: SchemaVersion,
  batch_id: Uuid,
  version: PositiveInteger,
  drug_id: Uuid,
  concentration: Concentration,
}, { additionalProperties: false });

export const TaskAcceptanceResourcesSchema = Type.Object({
  schema_version: SchemaVersion,
  projects: Type.Array(VisionProjectSnapshotSchema),
  models: Type.Array(VisionModelSnapshotSchema),
  batches: Type.Array(BatchConcentrationSnapshotSchema),
}, { additionalProperties: false });

export type BatchConcentrationSnapshot = DeepReadonly<Static<typeof BatchConcentrationSnapshotSchema>>;
export type TaskAcceptanceResources = DeepReadonly<Static<typeof TaskAcceptanceResourcesSchema>>;

export function createEmptyTaskAcceptanceResources(): TaskAcceptanceResources {
  return { schema_version: 1, projects: [], models: [], batches: [] };
}
