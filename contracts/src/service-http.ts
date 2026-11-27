import { PublicServiceConfigSchema } from "./service-config.js";
import { VisionCapabilitiesSchema } from "./vision-project.js";
import { VisionProjectPageSchema } from "./vision-project-query.js";
import { Type } from "@sinclair/typebox";
import type { TBoolean, TNull, TObject, TOptional, TOptionalWithFlag, TSchema, TUnion } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { ApiErrorSchema } from "./runtime.js";
import { StorageDiagnosticSchema } from "./storage-fault-diagnostics.js";
import { AnalysisReplySchema, CalibrationReplySchema } from "./standard-curve.js";
import { VisionArtifactPageSchema } from "./vision-artifact.js";
import { VisionResultsPageSchema } from "./vision-result.js";
import { TaskLogsPageSchema } from "./task-log.js";
import { CatalogPageSchema } from "./lab-catalog-query.js";
import { LayoutPageSchema } from "./layout-query.js";
import { LabImportLimitsSchema, LabImportPreviewSchema } from "./lab-data-import.js";
import { LabChangesPreviewSchema } from "./lab-data-changes.js";
import { LabDataSchemaViewSchema } from "./lab-data.js";
import { VisionModelSnapshotSchema, VisionProjectPreviewSchema, VisionProjectSnapshotSchema } from "./vision-project.js";
import { VisionModelPageSchema } from "./vision-model-query.js";
import { ReconciliationCaseSchema, ReconciliationPageSchema } from "./reconciliation-query.js";
import { DeviceListViewSchema, PlanPreviewViewSchema, RequestRecordSchema, ServiceSnapshotSchema, TaskSubmitInputSchema, TaskQueryViewSchema } from "./service-requests.js";

const exactlyOne = [
  { properties: { data: {} }, required: ["data"] },
  { properties: { error: {} }, required: ["error"] },
];
type ResponseProperties<S extends TSchema> = {
  service_instance_id: typeof Uuid; data: TOptionalWithFlag<S, true>; error: TOptional<typeof ApiErrorSchema>;
};
export type ApiResponseSchema<S extends TSchema> = TObject<ResponseProperties<S>>;
export type ApiWriteResponseSchema<S extends TSchema> = TObject<ResponseProperties<S> & {
  request_id: TUnion<[typeof Uuid, TNull]>; request_registered: TBoolean;
}>;
export function response<S extends TSchema>(data: S): ApiResponseSchema<S> {
  return Type.Object({ service_instance_id: Uuid, data: Type.Optional(data), error: Type.Optional(ApiErrorSchema) },
    { additionalProperties: false, oneOf: exactlyOne });
}
export const TaskSubmitHttpSchema = Type.Object({ ...TaskSubmitInputSchema.properties, service_instance_id: Uuid, request_id: Uuid },
  { additionalProperties: false });
export const ServiceResponseSchema: ApiResponseSchema<typeof ServiceSnapshotSchema> = response(ServiceSnapshotSchema);
export const ConfigResponseSchema: ApiResponseSchema<typeof PublicServiceConfigSchema> = response(PublicServiceConfigSchema);
export const StorageDiagnosticResponseSchema: ApiResponseSchema<typeof StorageDiagnosticSchema> = response(StorageDiagnosticSchema);
export const DeviceListResponseSchema: ApiResponseSchema<typeof DeviceListViewSchema> = response(DeviceListViewSchema);
export const CatalogResponseSchema: ApiResponseSchema<typeof CatalogPageSchema> = response(CatalogPageSchema);
export const LabImportLimitsResponseSchema: ApiResponseSchema<typeof LabImportLimitsSchema> = response(LabImportLimitsSchema);
export const LabImportPreviewResponseSchema: ApiResponseSchema<typeof LabImportPreviewSchema> = response(LabImportPreviewSchema);
export const LabChangesPreviewResponseSchema: ApiResponseSchema<typeof LabChangesPreviewSchema> = response(LabChangesPreviewSchema);
export const LayoutResponseSchema: ApiResponseSchema<typeof LayoutPageSchema> = response(LayoutPageSchema);
export const LabDataSchemaResponseSchema: ApiResponseSchema<typeof LabDataSchemaViewSchema> = response(LabDataSchemaViewSchema);
export const CalibrationReplyResponseSchema: ApiResponseSchema<typeof CalibrationReplySchema> = response(CalibrationReplySchema);
export const AnalysisReplyResponseSchema: ApiResponseSchema<typeof AnalysisReplySchema> = response(AnalysisReplySchema);
export const ReconciliationResponseSchema: ApiResponseSchema<typeof ReconciliationCaseSchema> = response(ReconciliationCaseSchema);
export const ReconciliationListResponseSchema: ApiResponseSchema<typeof ReconciliationPageSchema> = response(ReconciliationPageSchema);
export const VisionCapabilitiesResponseSchema: ApiResponseSchema<typeof VisionCapabilitiesSchema> = response(VisionCapabilitiesSchema);
export const VisionModelResponseSchema: ApiResponseSchema<typeof VisionModelSnapshotSchema> = response(VisionModelSnapshotSchema);
export const VisionModelListResponseSchema: ApiResponseSchema<typeof VisionModelPageSchema> = response(VisionModelPageSchema);
export const VisionProjectListResponseSchema: ApiResponseSchema<typeof VisionProjectPageSchema> = response(VisionProjectPageSchema);
export const VisionProjectResponseSchema: ApiResponseSchema<typeof VisionProjectSnapshotSchema> = response(VisionProjectSnapshotSchema);
export const VisionProjectPreviewResponseSchema: ApiResponseSchema<typeof VisionProjectPreviewSchema> = response(VisionProjectPreviewSchema);
import { CameraDirectorySchema, CameraFrameSchema } from "./usb-camera.js";
export const CameraDirectoryResponseSchema: ApiResponseSchema<typeof CameraDirectorySchema> = response(CameraDirectorySchema);
export const CameraFrameResponseSchema: ApiResponseSchema<typeof CameraFrameSchema> = response(CameraFrameSchema);
import { PlanPreflightViewSchema } from "./plan-preflight.js";
export const PlanPreflightResponseSchema = response(PlanPreflightViewSchema);
export const PlanPreviewResponseSchema: ApiResponseSchema<typeof PlanPreviewViewSchema> = response(PlanPreviewViewSchema);
export const TaskResponseSchema: ApiResponseSchema<typeof TaskQueryViewSchema> = response(TaskQueryViewSchema);
export const VisionArtifactListResponseSchema: ApiResponseSchema<typeof VisionArtifactPageSchema> = response(VisionArtifactPageSchema);
export const VisionResultsResponseSchema: ApiResponseSchema<typeof VisionResultsPageSchema> = response(VisionResultsPageSchema);
export const TaskLogsResponseSchema: ApiResponseSchema<typeof TaskLogsPageSchema> = response(TaskLogsPageSchema);
export const RequestResponseSchema: ApiResponseSchema<typeof RequestRecordSchema> = response(RequestRecordSchema);
export const ApiWriteResponseSchema: ApiWriteResponseSchema<typeof RequestRecordSchema> = Type.Object({
  ...response(RequestRecordSchema).properties, request_id: Type.Union([Uuid, Type.Null()]), request_registered: Type.Boolean(),
}, { additionalProperties: false, oneOf: exactlyOne });
