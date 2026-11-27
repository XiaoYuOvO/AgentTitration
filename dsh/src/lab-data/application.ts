import { randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import { LabEditMode, type LabImportFile } from "../../../contracts/src/lab-data-import.js";
import { ApiWriteResponseSchema, CameraDirectoryResponseSchema, CameraFrameResponseSchema, LabChangesPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import type { CameraSettings } from "../../../contracts/src/usb-camera.js";
import type { DispositionInput } from "../../../contracts/src/calibration-disposition.js";
import { CalibrationBoardRead, WorkbenchCalibrationResponseSchema, type CalibrationSettings, type CalibrationMove, type CalibrationPublish, type CalibrationSave, type CalibrationReconnect } from "../../../contracts/src/workbench-calibration.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { exportLabBytes, exportLabData } from "../../../shared-service/src/infrastructure/client/lab-export.js";
import { importLabFile, type LabImportContent } from "../../../shared-service/src/infrastructure/client/lab-import.js";
import { confirmedPost, httpResult, withService, type Connect, type WriteIdentity } from "../service-client.js";
import type { ExportLabDataSchema, LabQuerySection } from "./inputs.js";
import { LabDataQuery, type SectionInput } from "./query.js";
import { HolePlanResponseSchema, type HoleCaptureInput, type HolePlanConfirm, type HolePlanInput } from "../../../contracts/src/hole-registration.js";

type ImportSource = LabImportFile | LabImportContent;
type WithoutMode<T> = T extends unknown ? Omit<T, "mode"> : never;
type ImportCommit = Extract<ImportSource, { mode: LabEditMode.Commit }>;
type ImportPreview = Exclude<ImportSource, ImportCommit>;
type ExportFile = Static<typeof ExportLabDataSchema>;

import { PlanApplication } from "../plans/application.js";
import { RunOperations } from "../plans/run-operations.js";

export class LabDataApplication {
  private readonly queries = new LabDataQuery();

  readonly plans: PlanApplication;
  readonly runs: RunOperations;

  constructor(private readonly connect: Connect, directory?: string, private readonly management: Connect = connect) {
    this.plans = new PlanApplication(connect, directory, management);
    this.runs = new RunOperations(management, directory, connect);
  }

  listCameras(signal?: AbortSignal) {
    return withService(this.management, null, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Get, path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 5000,
    }, signal)), undefined, signal);
  }

  cameraFrame(id: string, signal?: AbortSignal) {
    return withService(this.management, null, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Get, path: `/cameras/${id}/frame`, response_schema: CameraFrameResponseSchema, timeout_ms: 6000,
    }, signal)), undefined, signal);
  }

  saveCamera(id: string, body: CameraSettings, instance: string, signal?: AbortSignal) {
    const request_id = randomUUID();
    return withService(this.management, request_id, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Post, path: `/cameras/${id}/settings`, body, request_id, response_schema: ApiWriteResponseSchema, timeout_ms: 6000,
    }, signal)), instance, signal);
  }

  readCalibration(signal?: AbortSignal) {
    return withService(this.management, null, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Get, path: `/calibration?read_board=${CalibrationBoardRead.Current}`, response_schema: WorkbenchCalibrationResponseSchema, timeout_ms: 15000,
    }, signal)), undefined, signal);
  }
  captureHole(body: HoleCaptureInput, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/holes/capture", body, identity, signal);
  }
  previewHoles(body: HolePlanInput, signal?: AbortSignal) {
    return withService(this.management, null, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Post, path: "/calibration/holes/preview", body, response_schema: HolePlanResponseSchema, timeout_ms: 15000,
    }, signal)), undefined, signal);
  }
  commitHoles(body: HolePlanConfirm, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/holes/commit", body, identity, signal);
  }

  moveCalibration(body: CalibrationMove, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/move", body, identity, signal, 120000);
  }
  dispositionCalibration(body: DispositionInput, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/disposition", body, identity, signal, 120000);
  }
  reconnectCalibration(body: CalibrationReconnect, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/reconnect", body, identity, signal, 120000);
  }

  saveCalibration(body: CalibrationSave, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/save", body, identity, signal);
  }

  publishCalibration(body: CalibrationPublish, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/publish", body, identity, signal);
  }

  settingsCalibration(body: CalibrationSettings, identity: WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.management, "/calibration/settings", body, identity, signal);
  }

  query<S extends LabQuerySection>(input: SectionInput<S>) {
    return withService(this.connect, null, async ({ client }) => httpResult(await this.queries.execute(client, input)));
  }

  previewChanges({ changes, reason, authorization_source }: LabChangesInput) {
    return withService(this.connect, null, async ({ client }) => httpResult(await client.request({
      method: HttpMethod.Post, path: "/lab-data/changes/preview", body: { changes, reason, authorization_source },
      response_schema: LabChangesPreviewResponseSchema, timeout_ms: 10000,
    })));
  }

  commitChanges({ changes, reason, authorization_source, ...identity }: LabChangesInput & WriteIdentity, signal?: AbortSignal) {
    return confirmedPost(this.connect, "/lab-data/changes", { changes, reason, authorization_source }, identity, signal);
  }

  previewImport(input: WithoutMode<ImportPreview>, signal?: AbortSignal) {
    return withService(this.connect, null, connection => importLabFile(connection, { ...input, mode: LabEditMode.Preview }, signal));
  }

  commitImport(input: WithoutMode<ImportCommit>, signal?: AbortSignal) {
    const request_id = (input.request_id ?? randomUUID()).toLowerCase();
    return withService(this.connect, request_id, connection =>
      importLabFile(connection, { ...input, mode: LabEditMode.Commit, request_id }, signal));
  }

  exportData(input: ExportFile | Omit<ExportFile, "output_path">, signal?: AbortSignal) {
    const { service_instance_id, request_id = randomUUID(), format, scope } = input;
    return withService(this.connect, request_id, async ({ client }) => {
      const params = { format, scope }, id = request_id.toLowerCase();
      if ("output_path" in input) {
        const result = await exportLabData(client, params, input.output_path, id, signal);
        return { ok: "output_path" in result && typeof result.output_path === "string", value: { ...result, request_id } };
      }
      const result = await exportLabBytes(client, params, id, signal);
      return { ok: "bytes" in result, value: { ...result, request_id } };
    }, service_instance_id, signal);
  }
}
