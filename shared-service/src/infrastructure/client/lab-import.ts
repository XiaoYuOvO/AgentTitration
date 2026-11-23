import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { LabFileFormat } from "../../../../contracts/src/lab-data-export.js";
import type { LabWorkbookAudit } from "../../../../contracts/src/lab-data-import.js";
import { LabEditMode, LabImportInputSchema, LabImportReceiptSchema, type LabImportFile, type LabImportInput } from "../../../../contracts/src/lab-data-import.js";
import { RequestStatus } from "../../../../contracts/src/runtime.js";
import { ApiWriteResponseSchema, LabImportLimitsResponseSchema, LabImportPreviewResponseSchema, ServiceResponseSchema } from "../../../../contracts/src/service-http.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ClientFailureCode, ClientResultKind, HttpMethod, type AuthenticatedHttpClient } from "./http-client.js";
import { decodeUtf8Json } from "./utf8-json.js";

export enum ImportFileError { Unavailable = "INPUT_UNAVAILABLE", Invalid = "INVALID_IMPORT_FILE", Cancelled = "CANCELLED" }
export type LocalImportFailure = { kind: ClientResultKind.Failure; code: ImportFileError | ClientFailureCode; request_id: string | null };
const validate = createValidator(LabImportInputSchema), receipt = createValidator(LabImportReceiptSchema);
type Connection = { client: AuthenticatedHttpClient<typeof ServiceResponseSchema>; service_instance_id: string };
type ImportFromContent<T> = T extends LabImportFile ? Omit<T, "input_path"> & { content_base64: string } : never;
export type LabImportContent = ImportFromContent<LabImportFile>;
type ImportSource = LabImportFile | LabImportContent;

class FileIssue extends Error {
  constructor(readonly code: LocalImportFailure["code"]) { super(code); }
}

async function readInput(path: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new FileIssue(ImportFileError.Unavailable);
    if (stat.size > limit) throw new FileIssue(ClientFailureCode.RequestTooLarge);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of file.createReadStream({ end: stat.size, autoClose: false, signal })) {
      length += chunk.length;
      if (length > stat.size) throw new FileIssue(ImportFileError.Unavailable);
      chunks.push(chunk);
    }
    if (length !== stat.size) throw new FileIssue(ImportFileError.Unavailable);
    return Buffer.concat(chunks, length);
  } finally { await file.close(); }
}

function decodeContent(encoded: string, limit: number): Buffer {
  if (encoded.length > 4 * Math.ceil(limit / 3)) throw new FileIssue(ClientFailureCode.RequestTooLarge);
  if (encoded.length % 4 !== 0) throw new FileIssue(ImportFileError.Invalid);
  const padding = encoded.endsWith("==") ? 2 : Number(encoded.endsWith("="));
  if (encoded.length / 4 * 3 - padding > limit) throw new FileIssue(ClientFailureCode.RequestTooLarge);
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new FileIssue(ImportFileError.Invalid);
  return bytes;
}

function fileInput(raw: unknown, args: ImportSource) {
  const wrapped = raw !== null && typeof raw === "object" && Object.keys(raw).every(key => key === "document" || key === "changes");
  const input = validate({ ...(wrapped ? raw : { document: raw }), reason: args.reason, authorization_source: args.authorization_source, format: args.format });
  if (!input.valid) throw new FileIssue(ImportFileError.Invalid);
  return input.value;
}

type Prepared = { body: LabImportInput | (LabWorkbookAudit & { expected_export_id?: string }); workbook?: Buffer; export_id?: string | null | undefined };
const prepare: Record<LabFileFormat, (bytes: Buffer, args: ImportSource, expectedExport?: string) => Prepared> = {
  [LabFileFormat.Json]: (bytes, args) => {
    let raw: unknown;
    try { raw = decodeUtf8Json(bytes); } catch { throw new FileIssue(ImportFileError.Invalid); }
    const body = fileInput(raw, args);
    return { body, export_id: "document" in body ? body.document.export_id.toLowerCase() : null };
  },
  [LabFileFormat.Xlsx]: (workbook, args, expectedExport) => ({ workbook, export_id: expectedExport, body: {
    reason: args.reason, authorization_source: args.authorization_source, ...(expectedExport && { expected_export_id: expectedExport }) } }),
};

async function postImport(client: Connection["client"], file: Prepared, import_bytes: number, request_id: string | null) {
  const post = { method: HttpMethod.Post, body: file.body, workbook: file.workbook, import_bytes, timeout_ms: 30000 } as const;
  if (request_id === null) {
    const value = await client.request({ ...post, path: "/lab-data/imports/preview", response_schema: LabImportPreviewResponseSchema });
    return { ok: value.kind === ClientResultKind.Response && value.status === 200, value };
  }
  const value = await client.request({ ...post, path: "/lab-data/imports", request_id, response_schema: ApiWriteResponseSchema });
  if (value.kind === ClientResultKind.Failure || value.status !== 202 || value.value.data?.status !== RequestStatus.Succeeded) {
    return { ok: false, value: { ...value, request_id } };
  }
  const checked = receipt(value.value.data.result);
  if (!checked.valid || (file.export_id !== undefined && checked.value.export_id !== file.export_id)) return { ok: false, value: { ...value, request_id, code: ClientFailureCode.InvalidResponse } };
  return { ok: true, value: { ...value, request_id } };
}

async function prepareFile(args: ImportSource, limit: number, signal?: AbortSignal, expectedExport?: string) {
  try {
    signal?.throwIfAborted();
    const bytes = "content_base64" in args ? decodeContent(args.content_base64, limit) : await readInput(args.input_path, limit, signal);
    const body = prepare[args.format](bytes, args, expectedExport);
    signal?.throwIfAborted();
    return { body } as const;
  } catch (error) {
    const code = error instanceof FileIssue ? error.code : ImportFileError.Unavailable;
    return { error: signal?.aborted ? ImportFileError.Cancelled : code } as const;
  }
}

export async function importLabFile({ client, service_instance_id }: Connection, args: ImportSource, signal?: AbortSignal, expectedExport?: string) {
  const request_id = args.mode === LabEditMode.Commit ? (args.request_id ?? randomUUID()).toLowerCase() : null;
  const fail = (code: LocalImportFailure["code"]) => ({ ok: false, value: { kind: ClientResultKind.Failure, code, request_id } satisfies LocalImportFailure });
  if (args.mode === LabEditMode.Commit && service_instance_id.toLowerCase() !== args.service_instance_id.toLowerCase()) return fail(ClientFailureCode.InstanceMismatch);
  const limits = await client.request({ method: HttpMethod.Get, path: "/lab-data/imports/limits", response_schema: LabImportLimitsResponseSchema, timeout_ms: 10000 });
  if (limits.kind === ClientResultKind.Failure || limits.status !== 200 || !limits.value.data) return { ok: false, value: { ...limits, request_id } };
  const { import_bytes } = limits.value.data;
  const file = await prepareFile(args, import_bytes, signal, expectedExport);
  if (file.error) return fail(file.error);
  return postImport(client, file.body, import_bytes, request_id);
}
