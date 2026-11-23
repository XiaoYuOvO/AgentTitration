import { Type } from "@sinclair/typebox";
import type { Static, TSchema } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { BatchSchema, DrugSchema, LabDataSchemaName, labDataSchemas } from "./lab-data.js";
import { PageCursorSchema, PageInputSchema } from "./layout-query.js";
import { SourceContainerSchema } from "./sources.js";

const strict = { additionalProperties: false } as const;
export const catalogSections = [LabDataSchemaName.Drugs, LabDataSchemaName.Batches, LabDataSchemaName.Sources, LabDataSchemaName.Inventory] as const;
export type CatalogSection = typeof catalogSections[number];
export const CatalogSectionSchema = Type.Union(catalogSections.map(section => Type.Literal(section)));
export const CatalogQuerySchema = Type.Union([
  Type.Object({ section: CatalogSectionSchema, id: Uuid }, strict),
  Type.Object({ section: CatalogSectionSchema, ...PageInputSchema.properties }, strict),
]);
function page<S extends CatalogSection, T extends TSchema>(section: S, row: T) {
  return Type.Object({ section: Type.Literal(section), items: Type.Array(row),
    next_cursor: Type.Union([PageCursorSchema, Type.Null()]) }, strict);
}
export const CatalogPageSchema = Type.Union([page(LabDataSchemaName.Drugs, DrugSchema),
  page(LabDataSchemaName.Batches, BatchSchema), page(LabDataSchemaName.Sources, SourceContainerSchema),
  page(LabDataSchemaName.Inventory, labDataSchemas[LabDataSchemaName.Inventory])]);
export type CatalogQuery = Static<typeof CatalogQuerySchema>;
export type CatalogPage = Static<typeof CatalogPageSchema>;

export const LabDataReadSchema = Type.Union([...CatalogQuerySchema.anyOf,
  Type.Object({ section: Type.Literal(LabDataSchemaName.Layout), ...PageInputSchema.properties }, strict)]);
export type LabDataRead = Static<typeof LabDataReadSchema>;

export function catalogQueryPath(section: `${LabDataRead["section"]}`, input: { id?: string; limit?: number; cursor?: string }): string {
  const params = new URLSearchParams();
  if (input.id !== undefined) params.set("id", input.id);
  if (input.limit !== undefined) params.set("limit", String(input.limit));
  if (input.cursor !== undefined) params.set("cursor", input.cursor);
  return "/lab-data/" + section + (params.size ? "?" + params : "");
}
