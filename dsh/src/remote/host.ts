import { bindTypertRemote, Remote } from "@deepseek-ai/dsh-typert-protocol";
import { RunOperationQuerySchema, RunOperationSubmitSchema } from "../plans/run-operation-inputs.js";
import type { PanelRunRead, PanelRunWrite } from "./types.js";
import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { LabChangesInputSchema } from "../../../contracts/src/lab-data-changes.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { LabDataApplication } from "../lab-data/application.js";
import { QueryLabDataSchema } from "../lab-data/inputs.js";
import { DshClientCode } from "../service-client-error.js";
import { PanelCommitImportSchema, PanelCommitSchema, PanelExportSchema, PanelImportSchema } from "./inputs.js";
import type { PanelChanges, PanelCommit, PanelCommitImport, PanelExport, PanelExportResult,
  PanelImport, PanelQuery, PanelResult } from "./types.js";

import { ConfigReloadHttpSchema } from "../../../contracts/src/service-config.js";
import type { PanelConfigReload } from "./types.js";
import { CheckSavedPlanSchema, QueryPlansSchema, SavePlanSchema } from "../plans/inputs.js";
import { PlanSchema } from "../../../contracts/src/plan.js";
import type { PanelPlan, PanelPreflight, PanelSavePlan, PanelQueryPlans } from "./types.js";
import { CameraIdSchema } from "../../../contracts/src/usb-camera.js";
import { PanelCameraSettingsSchema } from "./inputs.js";
import type { PanelCamera, PanelCameraSettings } from "./types.js";
import { CalibrationSettingsHttpSchema, CalibrationSaveHttpSchema, CalibrationPublishHttpSchema, CalibrationMoveHttpSchema, CalibrationReconnectHttpSchema } from "../../../contracts/src/workbench-calibration.js";
import { DispositionHttpSchema } from "../../../contracts/src/calibration-disposition.js";
import type { PanelCalibrationDisposition, PanelCalibrationSettings, PanelCalibrationSave, PanelCalibrationPublish, PanelCalibrationMove, PanelCalibrationReconnect } from "./types.js";
import { HoleCaptureHttpSchema, HolePlanInputSchema, HolePlanCommitSchema } from "../../../contracts/src/hole-registration.js";
import type { PanelHoleCapture, PanelHolePreview, PanelHoleCommit } from "./types.js";
const EmptyPanelInput = Type.Object({}, { additionalProperties: false });

async function checked<S extends TSchema, T>(schema: S, input: Static<S>, run: (valid: Static<S>) => Promise<T>) {
  const result = createValidator(schema)(input);
  if (!result.valid) return { ok: false, value: { error: { code: DshClientCode.InvalidArguments, issues: result.issues } } } as const;
  return run(result.value);
}

class LabPanelRemote {
  readonly typertRemote = bindTypertRemote(this, "atLabPanel", { namespace: "labData" });

  constructor(private readonly lab: LabDataApplication) {}

  @Remote
  readCalibration(input: Record<string, never>, signal: AbortSignal): Promise<PanelResult> {
    return checked(EmptyPanelInput, input, () => this.lab.readCalibration(signal));
  }
  @Remote
  captureHole(input: PanelHoleCapture, signal: AbortSignal): Promise<PanelResult> {
    return checked(HoleCaptureHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.captureHole(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  previewHoles(input: PanelHolePreview, signal: AbortSignal): Promise<PanelResult> {
    return checked(HolePlanInputSchema, input, body => this.lab.previewHoles(body, signal));
  }
  @Remote
  commitHoles(input: PanelHoleCommit, signal: AbortSignal): Promise<PanelResult> {
    return checked(HolePlanCommitSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.commitHoles(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  moveCalibration(input: PanelCalibrationMove, signal: AbortSignal): Promise<PanelResult> {
    return checked(CalibrationMoveHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.moveCalibration(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  dispositionCalibration(input: PanelCalibrationDisposition, signal: AbortSignal): Promise<PanelResult> {
    return checked(DispositionHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.dispositionCalibration(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  reconnectCalibration(input: PanelCalibrationReconnect, signal: AbortSignal): Promise<PanelResult> {
    return checked(CalibrationReconnectHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.reconnectCalibration(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  saveCalibration(input: PanelCalibrationSave, signal: AbortSignal): Promise<PanelResult> {
    return checked(CalibrationSaveHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.saveCalibration(body, { service_instance_id, request_id }, signal));
  }
  @Remote
  settingsCalibration(input: PanelCalibrationSettings, signal: AbortSignal): Promise<PanelResult> {
    return checked(CalibrationSettingsHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.settingsCalibration(body, { service_instance_id, request_id }, signal));
  }

  @Remote
  publishCalibration(input: PanelCalibrationPublish, signal: AbortSignal): Promise<PanelResult> {
    return checked(CalibrationPublishHttpSchema, input, ({ service_instance_id, request_id, ...body }) =>
      this.lab.publishCalibration(body, { service_instance_id, request_id }, signal));
  }

  @Remote
  listCameras(_input: Record<string, never>, signal: AbortSignal): Promise<PanelResult> {
    return this.lab.listCameras(signal);
  }
  @Remote
  cameraFrame(input: PanelCamera, signal: AbortSignal): Promise<PanelResult> {
    return checked(CameraIdSchema, input, value => this.lab.cameraFrame(value.camera_id, signal));
  }
  @Remote
  saveCamera(input: PanelCameraSettings, signal: AbortSignal): Promise<PanelResult> {
    return checked(PanelCameraSettingsSchema, input, ({ camera_id, service_instance_id, ...settings }) =>
      this.lab.saveCamera(camera_id, settings, service_instance_id, signal));
  }

  @Remote
  readServiceConfig(input: Record<string, never>, signal: AbortSignal): Promise<PanelResult> {
    return checked(EmptyPanelInput, input, () => this.lab.plans.readConfig(signal));
  }
  @Remote
  reloadServiceConfig(input: PanelConfigReload, signal: AbortSignal): Promise<PanelResult> {
    return checked(ConfigReloadHttpSchema, input, ({ service_instance_id, request_id, expected_config_revision }) =>
      this.lab.plans.reloadConfig(expected_config_revision, { service_instance_id, request_id }, signal));
  }
  @Remote
  preflightPlan(input: PanelPreflight): Promise<PanelResult> {
    return checked(CheckSavedPlanSchema, input, value => this.lab.plans.preflight(value));
  }
  @Remote
  previewPlan(input: PanelPlan): Promise<PanelResult> {
    return checked(PlanSchema, input, value => this.lab.plans.preview(value));
  }
  @Remote
  savePlan(input: PanelSavePlan, signal: AbortSignal): Promise<PanelResult> {
    return checked(SavePlanSchema, input, value => this.lab.plans.save(value, signal));
  }
  @Remote
  queryPlans(input: PanelQueryPlans): Promise<PanelResult> {
    return checked(QueryPlansSchema, input, value => this.lab.plans.query(value));
  }
  @Remote
  runOperationQuery(input: PanelRunRead, signal: AbortSignal): Promise<PanelResult> {
    return checked(RunOperationQuerySchema, input, value => this.lab.runs.query(value, signal));
  }
  @Remote
  runOperationSubmit(input: PanelRunWrite, signal: AbortSignal): Promise<PanelResult> {
    return checked(RunOperationSubmitSchema, input, value => this.lab.runs.submit(value, signal));
  }
  @Remote
  query(input: PanelQuery): Promise<PanelResult> {
    return checked(QueryLabDataSchema, input, value => this.lab.query(value));
  }
  @Remote
  previewChanges(input: PanelChanges): Promise<PanelResult> {
    return checked(LabChangesInputSchema, input, value => this.lab.previewChanges(value));
  }
  @Remote
  commitChanges(input: PanelCommit, signal: AbortSignal): Promise<PanelResult> {
    return checked(PanelCommitSchema, input, value => this.lab.commitChanges(value, signal));
  }
  @Remote
  previewImport(input: PanelImport, signal: AbortSignal): Promise<PanelResult> {
    return checked(PanelImportSchema, input, value => this.lab.previewImport(value, signal));
  }
  @Remote
  commitImport(input: PanelCommitImport, signal: AbortSignal): Promise<PanelResult> {
    return checked(PanelCommitImportSchema, input, value => this.lab.commitImport(value, signal));
  }
  @Remote
  exportData(input: PanelExport, signal: AbortSignal): Promise<PanelExportResult> {
    return checked(PanelExportSchema, input, value => this.lab.exportData(value, signal));
  }
}

export const inject = ["labData"];
export function apply(ctx: { labData: LabDataApplication; provide(key: "atLabPanel", value: LabPanelRemote): unknown }): void {
  ctx.provide("atLabPanel", new LabPanelRemote(ctx.labData));
}
