import { Type } from "@sinclair/typebox";
import type { Static, TSchema } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import { NonNegativeRationalSchema } from "./inventory.js";
import { LayoutSchema } from "./layout.js";
import { PhysicalBasisSchema, StateCertainty } from "./physical-state.js";
import { JsonValueSchema } from "./runtime.js";
import { SourceContainerSchema } from "./sources.js";
import { BatchConcentrationSnapshotSchema } from "./task-acceptance-resources.js";

export enum LabDataSchemaName {
  Drugs = "drugs", Batches = "batches", Sources = "sources", Inventory = "inventory", Layout = "layout",
  Replenish = "replenish", Count = "count", ReplaceBatch = "replace_batch",
}

const strict = { additionalProperties: false } as const;
const nullableText = Type.Union([Type.String({ maxLength: 4096 }), Type.Null()]);
export const DrugSchema = Type.Object({
  drug_id: Uuid, version: PositiveInteger, name: Type.String({ minLength: 1, maxLength: 256 }),
  cas_number: nullableText, description: nullableText,
}, strict);
export const BatchSchema = Type.Object({
  ...Type.Omit(BatchConcentrationSnapshotSchema, ["schema_version"]).properties,
  prepared_on: Type.Union([Type.String({ format: "date" }), Type.Null()]), notes: nullableText,
}, strict);

const inventory = { source_id: Uuid, version: PositiveInteger, reserved: NonNegativeRationalSchema };
export const UnknownLabInventorySchema = Type.Object({
  ...inventory, knowledge: Type.Literal(StateCertainty.Unknown), remaining: Type.Null(), basis: Type.Null(),
  evidence_ids: Type.Array(Uuid, { uniqueItems: true }),
}, strict);
const knownInventory = Type.Object({ ...inventory, knowledge: Type.Literal(StateCertainty.Known), remaining: NonNegativeRationalSchema,
  basis: PhysicalBasisSchema, evidence_ids: Type.Array(Uuid, { minItems: 1, uniqueItems: true }) }, strict);
const inventorySchema = Type.Union([knownInventory, UnknownLabInventorySchema]);
const displayMl = Type.String({ pattern: "^(0|[1-9][0-9]*)(\\.[0-9]{0,5}[1-9])?(?![\\s\\S])" });
export const LabInventoryRowSchema = Type.Union([
  Type.Object({ ...knownInventory.properties, remaining_ml: displayMl, reserved_ml: displayMl }, strict),
  Type.Object({ ...UnknownLabInventorySchema.properties, remaining_ml: Type.Null(), reserved_ml: displayMl }, strict),
]);

const adjustment = { source_id: Uuid, expected_inventory_version: PositiveInteger, observation: Type.String({ minLength: 1 }) };
const volumeDescription = "以 ml 表示，精确到整数纳升。";
const absoluteVolume = Type.Number({ minimum: 0, description: volumeDescription });
export const labDataSchemas = Object.freeze({
  [LabDataSchemaName.Drugs]: DrugSchema,
  [LabDataSchemaName.Batches]: BatchSchema,
  [LabDataSchemaName.Sources]: SourceContainerSchema,
  [LabDataSchemaName.Inventory]: inventorySchema,
  [LabDataSchemaName.Layout]: LayoutSchema,
  [LabDataSchemaName.Replenish]: Type.Object({ action: Type.Literal(LabDataSchemaName.Replenish), ...adjustment,
    volume_ml: Type.Number({ exclusiveMinimum: 0, description: volumeDescription }) }, strict),
  [LabDataSchemaName.Count]: Type.Object({ action: Type.Literal(LabDataSchemaName.Count), ...adjustment, volume_ml: absoluteVolume }, strict),
  [LabDataSchemaName.ReplaceBatch]: Type.Object({ action: Type.Literal(LabDataSchemaName.ReplaceBatch), ...adjustment,
    volume_ml: absoluteVolume, new_batch: Uuid, expected_source_version: PositiveInteger }, strict),
} satisfies Record<LabDataSchemaName, TSchema>);

export type LabDataRow<S extends LabDataSchemaName> = Static<typeof labDataSchemas[S]>;

export const LabDataSchemaQuerySchema = Type.Object({ name: Type.Enum(LabDataSchemaName) }, strict);
export const LabDataSchemaViewSchema = Type.Object({ ...LabDataSchemaQuerySchema.properties,
  schema: Type.Record(Type.String({ pattern: "^[\\s\\S]*$" }), Type.Ref(JsonValueSchema), strict),
}, strict);
