import { Type, type Static } from "@sinclair/typebox";
import { LabChangeResultSchema, LabChangesInputSchema } from "./lab-data-changes.js";
import { LabExportDocumentSchema, LabExportInputSchema } from "./lab-data-export.js";

const strict = { additionalProperties: false } as const;
const common = { format: LabExportInputSchema.properties.format, ...Type.Pick(LabChangesInputSchema, ["reason", "authorization_source"]).properties };
export const LabImportInputSchema = Type.Union([
  Type.Object({ ...common, document: LabExportDocumentSchema, changes: Type.Optional(LabChangesInputSchema.properties.changes) }, strict),
  Type.Object({ ...common, changes: LabChangesInputSchema.properties.changes }, strict),
]);
export const LabImportPreviewSchema = Type.Object({ paths: Type.Array(Type.String()), changes: Type.Array(LabChangeResultSchema) }, strict);
export type LabImportInput = Static<typeof LabImportInputSchema>;
export type LabImportPreview = Static<typeof LabImportPreviewSchema>;
