import { Type, type Static, type TObject, type TProperties } from "@sinclair/typebox";
import { PositiveInteger, SchemaVersion, Sha256, Uuid } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { labDataSchemas, LabDataSchemaName } from "./lab-data.js";
import { catalogSections } from "./lab-catalog-query.js";
import { LabCommitDraftSchema } from "./lab-data-commit.js";
import { RuntimeIdentitySchema } from "./runtime.js";

export enum LabFileFormat { Json = "json", Xlsx = "xlsx" }
const strict = { additionalProperties: false } as const;
export const exportSections = [...catalogSections, LabDataSchemaName.Layout] as const;
const scope = Type.Array(Type.Union(exportSections.map(section => Type.Literal(section))), { minItems: 1, uniqueItems: true });
export const LabExportInputSchema = Type.Object({ format: Type.Enum(LabFileFormat), scope }, strict);
export const LabExportHttpSchema = Type.Object({ ...LabExportInputSchema.properties, request_id: Uuid, service_instance_id: Uuid }, strict);
const meta = { schema_version: SchemaVersion, export_id: Uuid, data_identity: Type.Pick(RuntimeIdentitySchema, ["volume_id", "directory_file_id"]), scope };
const data = Type.Object({
  drugs: Type.Optional(Type.Array(labDataSchemas.drugs)), batches: Type.Optional(Type.Array(labDataSchemas.batches)),
  sources: Type.Optional(Type.Array(labDataSchemas.sources)), inventory: Type.Optional(Type.Array(labDataSchemas.inventory)), layout: Type.Optional(labDataSchemas.layout),
}, strict);
export const LabExportDocumentSchema = Type.Object({ ...meta, data }, strict);
const reference = Type.Object({ byte_length: PositiveInteger, sha256: Sha256 }, strict);
export const LabExportReceiptSchema = Type.Union([
  Type.Object({ ...meta, format: Type.Literal(LabFileFormat.Json), ...reference.properties }, strict),
  Type.Object({ ...meta, format: Type.Literal(LabFileFormat.Xlsx), ...reference.properties, baseline: reference }, strict),
]);
const correlation = LabCommitDraftSchema.properties.correlation;
export const LabExportDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.LabDataExported), correlation, payload: LabExportReceiptSchema }, strict);
function exportRecord<P extends TProperties>(payload: TObject<P>) {
  return Type.Object({ ...createJournalRecordSchema(JournalEventType.LabDataExported, payload).properties, correlation }, strict);
}
export const LabExportRecordSchema = Type.Union([exportRecord(LabExportReceiptSchema.anyOf[0]), exportRecord(LabExportReceiptSchema.anyOf[1])]);
export type LabExportInput = Static<typeof LabExportInputSchema>;
export type LabExportHttp = Static<typeof LabExportHttpSchema>;
export type LabExportReceipt = Static<typeof LabExportReceiptSchema>;
export type LabExportDocument = Static<typeof LabExportDocumentSchema>;
export type LabExportDraft = Static<typeof LabExportDraftSchema>;
