import type { Static } from "@sinclair/typebox";
import type { RunRead, RunWrite } from "../plans/run-operation-inputs.js";
export type PanelRunRead = RunRead & JsonObject;
export type PanelRunWrite = RunWrite & JsonObject;
import type { LabChangesInputSchema } from "../../../contracts/src/lab-data-changes.js";
import type { PanelCommitImportSchema, PanelCommitSchema, PanelExportSchema, PanelImportSchema } from "./inputs.js";
import type { SchemaIssue } from "../../../contracts/src/validation.js";
import type { ClientPurpose } from "../../../contracts/src/common.js";
import type { ApiErrorSchema, JsonObject, JsonValue } from "../../../contracts/src/runtime.js";
import type { ClientFailureCode, ClientResultKind, ClientWriteOutcome } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { ExportFileError } from "../../../shared-service/src/infrastructure/client/lab-export.js";
import type { ImportFileError } from "../../../shared-service/src/infrastructure/client/lab-import.js";
import type { DiscoveryFailureCode } from "../../../shared-service/src/infrastructure/client/discovery.js";
import type { LocalServiceClientCode } from "../../../shared-service/src/infrastructure/client/local-service-client.js";
import type { DshClientCode } from "../service-client-error.js";
import type { QueryLabDataSchema } from "../lab-data/inputs.js";
import type { CameraIdSchema } from "../../../contracts/src/usb-camera.js";
import type { PanelCameraSettingsSchema } from "./inputs.js";
import type { CalibrationSettingsHttpSchema, CalibrationSaveHttpSchema, CalibrationPublishHttpSchema, CalibrationMoveHttpSchema, CalibrationReconnectHttpSchema } from "../../../contracts/src/workbench-calibration.js";
export type PanelCalibrationSave = Static<typeof CalibrationSaveHttpSchema> & JsonObject;
export type PanelCalibrationSettings = Static<typeof CalibrationSettingsHttpSchema> & JsonObject;
export type PanelCalibrationPublish = Static<typeof CalibrationPublishHttpSchema> & JsonObject;
export type PanelCalibrationMove = Static<typeof CalibrationMoveHttpSchema> & JsonObject;
import type { DispositionHttpSchema } from "../../../contracts/src/calibration-disposition.js";
export type PanelCalibrationDisposition = Static<typeof DispositionHttpSchema> & JsonObject;
export type PanelCalibrationReconnect = Static<typeof CalibrationReconnectHttpSchema> & JsonObject;
export type PanelCamera = Static<typeof CameraIdSchema> & JsonObject;
export type PanelCameraSettings = Static<typeof PanelCameraSettingsSchema> & JsonObject;

import type { Plan } from "../../../contracts/src/plan.js";
import type { CheckSavedPlan, SavePlan, QueryPlans } from "../plans/inputs.js";
import type { HoleCaptureHttpSchema, HolePlanInputSchema, HolePlanCommitSchema } from "../../../contracts/src/hole-registration.js";
export type PanelHoleCapture = Static<typeof HoleCaptureHttpSchema> & JsonObject;
export type PanelHolePreview = Static<typeof HolePlanInputSchema> & JsonObject;
export type PanelHoleCommit = Static<typeof HolePlanCommitSchema> & JsonObject;
export type PanelPreflight = CheckSavedPlan & JsonObject;
export type PanelPlan = Plan & JsonObject;
export type PanelSavePlan = SavePlan & JsonObject;
export type PanelQueryPlans = QueryPlans & JsonObject;

export type PanelQuery = Static<typeof QueryLabDataSchema> & JsonObject;
export type PanelChanges = Static<typeof LabChangesInputSchema> & JsonObject;
export type PanelCommit = Static<typeof PanelCommitSchema> & JsonObject;
export type PanelImport = Static<typeof PanelImportSchema> & JsonObject;
export type PanelCommitImport = Static<typeof PanelCommitImportSchema> & JsonObject;
export type PanelExport = Static<typeof PanelExportSchema> & JsonObject;

type PanelHttpBody = {
  service_instance_id: string;
  data?: JsonValue;
  error?: Pick<Static<typeof ApiErrorSchema>, "code" | "message"> & { details: JsonValue };
  request_id?: string | null;
  request_registered?: boolean;
};
type PanelValue = {
  kind?: ClientResultKind;
  status?: number | null;
  value?: PanelHttpBody;
  correlation?: { purpose: ClientPurpose; session_id: string; service_instance_id: string; request_id: string | null };
  request_id?: string | null;
  write_outcome?: ClientWriteOutcome | null;
  code?: ClientFailureCode | ImportFileError;
  error?: { code: DshClientCode | DiscoveryFailureCode | LocalServiceClientCode; issues?: SchemaIssue[] };
};
export type PanelResult = { ok: boolean; value: PanelValue };
export type PanelExportResult = { ok: boolean; value: PanelValue & { bytes?: Uint8Array; file_error?: ExportFileError | ClientFailureCode } };

export type PanelConfigReload = { service_instance_id: string; request_id: string; expected_config_revision: number };
