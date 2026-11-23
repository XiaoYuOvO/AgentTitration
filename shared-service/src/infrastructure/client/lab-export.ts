import { createHash, randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { type LabExportInput, type LabExportReceipt, LabExportReceiptSchema } from "../../../../contracts/src/lab-data-export.js";
import { RequestStatus } from "../../../../contracts/src/runtime.js";
import { ApiWriteResponseSchema, ServiceResponseSchema } from "../../../../contracts/src/service-http.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ClientFailureCode, ClientResultKind, HttpMethod, TransportFailure, type AuthenticatedHttpClient } from "./http-client.js";

export enum ExportFileError { Conflict = "OUTPUT_CONFLICT", Unavailable = "OUTPUT_UNAVAILABLE", Cancelled = "CANCELLED" }
type Client = AuthenticatedHttpClient<typeof ServiceResponseSchema>;
const validateReceipt = createValidator(LabExportReceiptSchema);
const exists = (error: unknown) => error instanceof Error && "code" in error && error.code === "EEXIST";

async function matches(path: string, receipt: LabExportReceipt): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== receipt.byte_length) return false;
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ end: receipt.byte_length, autoClose: false })) hash.update(chunk);
    return hash.digest("hex") === receipt.sha256;
  } finally { await file.close(); }
}

async function save(client: Client, receipt: LabExportReceipt, path: string, signal: AbortSignal) {
  const temporary = join(dirname(path), "." + randomUUID() + ".tmp");
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await client.downloadExport(receipt, chunk => file.writeFile(chunk), signal);
      await file.sync();
    } finally { await file.close(); }
    signal.throwIfAborted();
    try { await link(temporary, path); }
    catch (error) {
      if (!exists(error)) throw error;
      if (!await matches(path, receipt)) return ExportFileError.Conflict;
    }
    return null;
  } finally { await unlink(temporary); }
}

function matchingReceipt(raw: unknown, input: LabExportInput) {
  const checked = validateReceipt(raw);
  if (!checked.valid) return null;
  const receipt = checked.value;
  return receipt.format === input.format && receipt.scope.length === input.scope.length && input.scope.every(section => receipt.scope.includes(section)) ? receipt : null;
}

async function saveResult(client: Client, receipt: LabExportReceipt, output: string, signal?: AbortSignal) {
  const output_path = resolve(output), deadline = AbortSignal.timeout(30000);
  const bounded = signal ? AbortSignal.any([deadline, signal]) : deadline;
  try {
    const file_error = await save(client, receipt, output_path, bounded);
    return file_error ? { file_error } : { output_path };
  } catch (error) {
    if (bounded.aborted) return { file_error: deadline.aborted ? ClientFailureCode.Timeout : ExportFileError.Cancelled };
    return { file_error: error instanceof TransportFailure ? error.code : ExportFileError.Unavailable };
  }
}

export async function exportLabData(client: Client, input: LabExportInput, output: string, request_id: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const result = await client.request({ method: HttpMethod.Post, path: "/lab-data/exports", body: input, request_id,
    response_schema: ApiWriteResponseSchema, timeout_ms: 30000 });
  if (result.kind === ClientResultKind.Failure || result.status !== 202) return result;
  if (result.value.data?.status !== RequestStatus.Succeeded) return { ...result, file_error: ClientFailureCode.ServiceRejected };
  const receipt = matchingReceipt(result.value.data.result, input);
  if (!receipt) return { ...result, file_error: ClientFailureCode.InvalidResponse };
  return { ...result, ...await saveResult(client, receipt, output, signal) };
}
