import { randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { LabChangesInput } from "../../../contracts/src/lab-data-changes.js";
import { LabEditMode, type LabImportFile } from "../../../contracts/src/lab-data-import.js";
import { LabChangesPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { exportLabData } from "../../../shared-service/src/infrastructure/client/lab-export.js";
import { importLabFile } from "../../../shared-service/src/infrastructure/client/lab-import.js";
import { confirmedPost, httpResult, withService, type Connect, type WriteIdentity } from "../service-client.js";
import type { ExportLabDataSchema, LabQuerySection } from "./inputs.js";
import { LabDataQuery, type SectionInput } from "./query.js";

type ImportCommit = Extract<LabImportFile, { mode: LabEditMode.Commit }>;
type ImportPreview = Exclude<LabImportFile, ImportCommit>;

export class LabDataApplication {
  private readonly queries = new LabDataQuery();

  constructor(private readonly connect: Connect) {}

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

  previewImport(input: Omit<ImportPreview, "mode">, signal?: AbortSignal) {
    return withService(this.connect, null, connection => importLabFile(connection, { ...input, mode: LabEditMode.Preview }, signal));
  }

  commitImport(input: Omit<ImportCommit, "mode">, signal?: AbortSignal) {
    const request_id = (input.request_id ?? randomUUID()).toLowerCase();
    return withService(this.connect, request_id, connection =>
      importLabFile(connection, { ...input, mode: LabEditMode.Commit, request_id }, signal));
  }

  exportData({ format, scope, service_instance_id, output_path, request_id = randomUUID() }: Static<typeof ExportLabDataSchema>, signal?: AbortSignal) {
    return withService(this.connect, request_id, async ({ client }) => {
      const result = await exportLabData(client, { format, scope }, output_path, request_id.toLowerCase(), signal);
      return { ok: "output_path" in result && typeof result.output_path === "string", value: { ...result, request_id } };
    }, service_instance_id, signal);
  }
}
