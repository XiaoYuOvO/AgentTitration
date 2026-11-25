import { Type } from "@sinclair/typebox";
import { Uuid } from "../../../contracts/src/common.js";
import { LabChangesInputSchema } from "../../../contracts/src/lab-data-changes.js";
import { LabExportInputSchema, LabFileFormat } from "../../../contracts/src/lab-data-export.js";
import { LabWorkbookAuditSchema } from "../../../contracts/src/lab-data-import.js";
import { CameraIdSchema, CameraSettingsSchema } from "../../../contracts/src/usb-camera.js";

const closed = { additionalProperties: false } as const;
const identity = { service_instance_id: Uuid, request_id: Type.Optional(Uuid) };
export const PanelCommitSchema = Type.Object({ ...LabChangesInputSchema.properties, ...identity }, closed);
export const PanelImportSchema = Type.Object({ ...LabWorkbookAuditSchema.properties, format: Type.Enum(LabFileFormat),
  content_base64: Type.String() }, closed);
export const PanelCommitImportSchema = Type.Object({ ...PanelImportSchema.properties, ...identity }, closed);
export const PanelExportSchema = Type.Object({ ...LabExportInputSchema.properties, ...identity }, closed);
export const PanelCameraSettingsSchema = Type.Object({ ...CameraIdSchema.properties, ...CameraSettingsSchema.properties,
  service_instance_id: Uuid }, closed);
