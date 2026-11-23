import { Type } from "@sinclair/typebox";
import type { Static, TSchema } from "@sinclair/typebox";
import { SourceContainerSchema } from "./sources.js";
import { LayoutSchema } from "./layout.js";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import { BatchSchema, DrugSchema, LabDataSchemaName, labDataSchemas } from "./lab-data.js";

const strict = { additionalProperties: false } as const;
function change<S extends LabDataSchemaName, T extends TSchema>(section: S, value: T) {
  return Type.Object({ section: Type.Literal(section), id: Uuid, expected_version: NonNegativeInteger, value }, strict);
}
const drug = change(LabDataSchemaName.Drugs, Type.Omit(DrugSchema, ["drug_id", "version"]));
const batch = change(LabDataSchemaName.Batches, Type.Omit(BatchSchema, ["batch_id", "version"]));
const layout = Type.Object({ section: Type.Literal(LabDataSchemaName.Layout), id: Uuid, expected_layout_version: PositiveInteger,
  value: Type.Omit(LayoutSchema, ["schema_version", "layout_id", "version"]) }, strict);
const sourceFields = ["schema_version", "source_id", "version"] as const;
const source = change(LabDataSchemaName.Sources, Type.Union([Type.Omit(SourceContainerSchema.anyOf[0], sourceFields),
  Type.Omit(SourceContainerSchema.anyOf[1], sourceFields)]));
const inventorySection = Type.Literal(LabDataSchemaName.Inventory);
const count = labDataSchemas[LabDataSchemaName.Count], replenish = labDataSchemas[LabDataSchemaName.Replenish];
const replace = labDataSchemas[LabDataSchemaName.ReplaceBatch];
const inventoryReplace = Type.Object({ section: inventorySection, ...replace.properties }, strict);
const inventoryCount = Type.Object({ section: inventorySection, ...count.properties }, strict);
const inventoryReplenish = Type.Object({ section: inventorySection, ...replenish.properties }, strict);
const observationFields = ["action", "volume_ml", "observation"] as const;
const observation = Type.Union([Type.Pick(count, observationFields), Type.Pick(replenish, observationFields),
  Type.Pick(replace, [...observationFields, "new_batch"])]);
const entry = Type.Union([drug, batch, source, layout, inventoryCount, inventoryReplenish, inventoryReplace]);
export const LabChangesInputSchema = Type.Object({
  changes: Type.Array(entry, { minItems: 1 }), reason: Type.String({ minLength: 1, maxLength: 512 }),
  authorization_source: Type.String({ minLength: 1, maxLength: 256 }),
}, strict);
export const LabChangeResultSchema = Type.Union([
  Type.Object({ ...Type.Omit(drug, ["value"]).properties, record: DrugSchema }, strict),
  Type.Object({ ...Type.Omit(batch, ["value"]).properties, record: BatchSchema }, strict),
  Type.Object({ ...Type.Omit(source, ["value"]).properties, record: SourceContainerSchema }, strict),
  Type.Object({ section: inventorySection, id: Uuid, expected_version: PositiveInteger, record: labDataSchemas[LabDataSchemaName.Inventory].anyOf[0],
    adjustment: observation }, strict),
  Type.Object({ section: layout.properties.section, id: Uuid, expected_version: PositiveInteger, record: LayoutSchema }, strict),
]);
export const LabChangesPreviewSchema = Type.Object({ changes: Type.Array(LabChangeResultSchema, { minItems: 1 }) }, strict);
export type LabChangesInput = Static<typeof LabChangesInputSchema>;
export type LabChange = LabChangesInput["changes"][number];
export type LabChangesPreview = Static<typeof LabChangesPreviewSchema>;
