import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import { LabChangeResultSchema, LabChangesInputSchema } from "./lab-data-changes.js";
import { LabExportDocumentSchema, LabFileFormat } from "./lab-data-export.js";

const strict = { additionalProperties: false } as const;
const common = { format: Type.Literal(LabFileFormat.Json), ...Type.Pick(LabChangesInputSchema, ["reason", "authorization_source"]).properties };
export const LabImportInputSchema = Type.Union([
  Type.Object({ ...common, document: LabExportDocumentSchema, changes: Type.Optional(LabChangesInputSchema.properties.changes) }, strict),
  Type.Object({ ...common, changes: LabChangesInputSchema.properties.changes }, strict),
]);
const request = { service_instance_id: Uuid, request_id: Uuid };
export const LabWorkbookAuditSchema = Type.Object(Type.Pick(LabChangesInputSchema, ["reason", "authorization_source"]).properties, strict);
export const LabWorkbookRequestSchema = Type.Object({ ...LabWorkbookAuditSchema.properties, ...request, expected_export_id: Type.Optional(Uuid) }, strict);
export type LabWorkbookAudit = Static<typeof LabWorkbookAuditSchema>;
export const LabImportHttpSchema = Type.Union([
  Type.Object({ ...LabImportInputSchema.anyOf[0].properties, ...request }, strict),
  Type.Object({ ...LabImportInputSchema.anyOf[1].properties, ...request }, strict),
]);
export enum LabEditMode { Preview = "preview", Commit = "commit" }
export const LabImportLimitsSchema = Type.Object({ import_bytes: PositiveInteger }, strict);
export const workbookMedia = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const file = { ...common, format: Type.Enum(LabFileFormat), input_path: Type.String({ minLength: 1 }) };
const previewFile = Type.Object({ ...file, mode: Type.Optional(Type.Literal(LabEditMode.Preview)) }, strict);
const commitFile = Type.Object({ ...file, mode: Type.Literal(LabEditMode.Commit), service_instance_id: Uuid, request_id: Type.Optional(Uuid) }, strict);
export const LabImportFileSchema = Object.assign(Type.Union([previewFile, commitFile], { ...strict, properties: { ...file,
  mode: Type.Optional(Type.Enum(LabEditMode)), service_instance_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid) } }), { type: previewFile.type });
export type LabImportFile = Static<typeof LabImportFileSchema>;
export const LabImportReceiptSchema = Type.Object({ export_id: Type.Union([Uuid, Type.Null()]), changed_count: NonNegativeInteger }, strict);
export type LabImportHttp = Static<typeof LabImportHttpSchema>;
export type LabImportReceipt = Static<typeof LabImportReceiptSchema>;
export const LabImportPreviewSchema = Type.Object({ paths: Type.Array(Type.String()), changes: Type.Array(LabChangeResultSchema) }, strict);
export type LabImportInput = Static<typeof LabImportInputSchema>;
export type LabImportPreview = Static<typeof LabImportPreviewSchema>;
