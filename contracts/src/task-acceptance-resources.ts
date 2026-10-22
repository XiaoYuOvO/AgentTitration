import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Uuid, type DeepReadonly } from "./common.js";
import { VisionModelSnapshotSchema, VisionProjectSnapshotSchema } from "./vision-project.js";

const Concentration = Type.Union([
  Type.Object({
    value: Type.Number({ minimum: 0 }),
    unit: Type.Union([
      Type.Literal("mol/L"), Type.Literal("mmol/L"), Type.Literal("mol/mL"),
      Type.Literal("g/L"), Type.Literal("mg/mL"),
    ]),
  }, { additionalProperties: false }),
  Type.Object({
    value: Type.Number({ minimum: 0, maximum: 100 }),
    unit: Type.Union([
      Type.Literal("percent_mass"), Type.Literal("percent_volume"), Type.Literal("percent_mass_volume"),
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
