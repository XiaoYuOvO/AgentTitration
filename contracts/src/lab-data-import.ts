import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, Uuid } from "./common.js";
import { LabChangeResultSchema, LabChangesInputSchema } from "./lab-data-changes.js";
import { LabExportDocumentSchema, LabExportInputSchema } from "./lab-data-export.js";

const strict = { additionalProperties: false } as const;
const common = { format: LabExportInputSchema.properties.format, ...Type.Pick(LabChangesInputSchema, ["reason", "authorization_source"]).properties };
export const LabImportInputSchema = Type.Union([
  Type.Object({ ...common, document: LabExportDocumentSchema, changes: Type.Optional(LabChangesInputSchema.properties.changes) }, strict),
  Type.Object({ ...common, changes: LabChangesInputSchema.properties.changes }, strict),
]);
const request = { service_instance_id: Uuid, request_id: Uuid };
export const LabImportHttpSchema = Type.Union([
  Type.Object({ ...LabImportInputSchema.anyOf[0].properties, ...request }, strict),
  Type.Object({ ...LabImportInputSchema.anyOf[1].properties, ...request }, strict),
]);
export const LabImportReceiptSchema = Type.Object({ export_id: Type.Union([Uuid, Type.Null()]), changed_count: NonNegativeInteger }, strict);
export type LabImportHttp = Static<typeof LabImportHttpSchema>;
export type LabImportReceipt = Static<typeof LabImportReceiptSchema>;
export const LabImportPreviewSchema = Type.Object({ paths: Type.Array(Type.String()), changes: Type.Array(LabChangeResultSchema) }, strict);
export type LabImportInput = Static<typeof LabImportInputSchema>;
export type LabImportPreview = Static<typeof LabImportPreviewSchema>;
