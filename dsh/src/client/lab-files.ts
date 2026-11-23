import { Value } from "@sinclair/typebox/value";
import type { FormatDefinition } from "ajv";
import { fullFormats } from "ajv-formats/dist/formats.js";
import { FormatRegistry } from "@sinclair/typebox";
import { LabExportReceiptSchema, LabFileFormat, type LabExportInput, type LabExportReceipt } from "../../../contracts/src/lab-data-export.js";
import { LabImportPreviewSchema, LabImportReceiptSchema } from "../../../contracts/src/lab-data-import.js";
import { JsonValueSchema } from "../../../contracts/src/runtime.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import type { PanelCommitImport } from "agent-titration/panel-types";
import type { Translate } from "./locale.js";
import { confirmedRecord, responseBody, type LabRemote } from "./response.js";

const date = fullFormats.date as FormatDefinition<string>;
if (typeof date.validate !== "function") throw new Error("缺少批次日期格式校验器。");
FormatRegistry.Set("date", date.validate);

export type FilePreview = { paths: string[]; changes: number; commit: PanelCommitImport & { request_id: string } };
export type Download = { blob: Blob; filename: string; receipt: LabExportReceipt };

async function readBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))));
  return chunks.join("");
}

export async function previewFile(lab: LabRemote, file: File, reason: string, t: Translate, signal: AbortSignal): Promise<FilePreview> {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const format = Object.values(LabFileFormat).find(item => item === extension);
  if (!format) throw new Error(t("fileFormatError"));
  const input = { format, reason, content_base64: await readBase64(file), authorization_source: "DSH 面板文件导入" };
  signal.throwIfAborted();
  const body = responseBody(await lab.previewImport(input, signal), t);
  if (!Value.Check(LabImportPreviewSchema, [JsonValueSchema], body.data)) throw new Error(t("invalid"));
  return { paths: body.data.paths, changes: body.data.changes.length, commit: { ...input, service_instance_id: body.service_instance_id, request_id: crypto.randomUUID() } };
}

export async function commitFile(lab: LabRemote, preview: FilePreview, t: Translate, signal: AbortSignal) {
  const input = preview.commit;
  const body = responseBody(await lab.commitImport(input, signal), t);
  const { result } = confirmedRecord(body, input.service_instance_id, input.request_id, t);
  if (!Value.Check(LabImportReceiptSchema, result)) throw new Error(t("invalid"));
  return result;
}

const media = { [LabFileFormat.Json]: "application/json", [LabFileFormat.Xlsx]: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
export async function exportFile(lab: LabRemote, input: LabExportInput, t: Translate, signal: AbortSignal): Promise<Download> {
  const identity = responseBody(await lab.query({ section: LabQuerySection.Drugs, limit: 1 }), t);
  signal.throwIfAborted();
  const instance = identity.service_instance_id, request_id = crypto.randomUUID();
  const reply = await lab.exportData({ ...input, service_instance_id: instance, request_id }, signal);
  if (reply.ok && reply.value.value.file_error) throw new Error([reply.value.value.file_error, request_id].join(" · "));
  const body = responseBody(reply, t);
  const { result } = confirmedRecord(body, instance, request_id, t);
  if (!Value.Check(LabExportReceiptSchema, result) || !reply.ok) throw new Error(t("invalid"));
  const bytes = reply.value.value.bytes;
  if (!bytes || bytes.length !== result.byte_length || result.format !== input.format) throw new Error(t("invalid"));
  return { blob: new Blob([bytes], { type: media[result.format] }), filename: result.export_id + "." + result.format, receipt: result };
}
