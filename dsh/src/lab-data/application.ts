import { randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import { LabEditMode, type LabImportFile } from "../../../contracts/src/lab-data-import.js";
import { LabChangesPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { exportLabBytes, exportLabData } from "../../../shared-service/src/infrastructure/client/lab-export.js";
import { importLabFile, type LabImportContent } from "../../../shared-service/src/infrastructure/client/lab-import.js";
import { confirmedPost, httpResult, withService, type Connect, type WriteIdentity } from "../service-client.js";
import type { ExportLabDataSchema, LabQuerySection } from "./inputs.js";
import { LabDataQuery, type SectionInput } from "./query.js";

type ImportSource = LabImportFile | LabImportContent;
type WithoutMode<T> = T extends unknown ? Omit<T, "mode"> : never;
type ImportCommit = Extract<ImportSource, { mode: LabEditMode.Commit }>;
type ImportPreview = Exclude<ImportSource, ImportCommit>;
type ExportFile = Static<typeof ExportLabDataSchema>;

import { PlanApplication } from "../plans/application.js";

export class LabDataApplication {
  private readonly queries = new LabDataQuery();

  readonly plans: PlanApplication;

  constructor(private readonly connect: Connect, directory?: string) { this.plans = new PlanApplication(connect, directory); }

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
