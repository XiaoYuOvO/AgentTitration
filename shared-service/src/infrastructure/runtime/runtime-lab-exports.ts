import { createHash } from "node:crypto";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import { LabFileFormat, type LabExportDocument, type LabExportDraft, type LabExportInput, type LabExportReceipt } from "../../../../contracts/src/lab-data-export.js";
import { ApiErrorCode, type RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../../contracts/src/service-requests.js";
import { layoutRecordCount } from "../../domain/runtime-data-references.js";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
import type { LabExportStore, PreparedLabExport } from "../../application/service-lab-export.js";
import { FileStatus } from "../../ports/platform.js";
import { AtomicFilePublisher, CandidateCreationState, CandidatePreparationStatus, type CandidatePreparationFiles } from "../persistence/candidate-file.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { readBoundedFile } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

import type { FileReference } from "../persistence/file-verification.js";
import type { LabExportFile } from "../../ports/requests.js";
import type { LabWorkbookAudit } from "../../../../contracts/src/lab-data-import.js";
import { decodeLabWorkbook } from "../lab-workbook/import-workbook.js";
import { LAB_EXPORT_DIRECTORY } from "../artifact-cleanup-path.js";
import { encodeLabWorkbook } from "../lab-workbook/export-workbook.js";

const pathOf = (id: string, format: LabFileFormat) => LAB_EXPORT_DIRECTORY + "/" + id.toLowerCase() + "." + format;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

const reference = (bytes: Uint8Array) => ({ byte_length: bytes.byteLength, sha256: digest(bytes) });
type ExportMeta = Omit<LabExportDocument, "data">;
const encoders = {
  [LabFileFormat.Json]: async (meta, _data, baseline) => ({
    bytes: baseline, baseline, receipt: { ...meta, format: LabFileFormat.Json, ...reference(baseline) } }),
  [LabFileFormat.Xlsx]: async (meta, data, baseline) => {
    const bytes = await encodeLabWorkbook({ ...meta, data });
    return { bytes, baseline, receipt: { ...meta, format: LabFileFormat.Xlsx, ...reference(bytes), baseline: reference(baseline) } };
  },
} satisfies Record<LabFileFormat, (meta: ExportMeta, data: LabExportDocument["data"], baseline: Buffer) => Promise<PreparedLabExport>>;

const sections = {
  [LabDataSchemaName.Drugs]: (view, data) => (data.drugs = view.drugs.rows).length,
  [LabDataSchemaName.Batches]: (view, data) => (data.batches = view.batches.rows).length,
  [LabDataSchemaName.Inventory]: (view, data) => (data.inventory = view.inventory.rows).length,
  [LabDataSchemaName.Sources]: (view, data) => (data.sources = view.sources.rows).length,
  [LabDataSchemaName.Layout]: (view, data) => {
    const layout = data.layout = view.layout.record;
    return layoutRecordCount(layout);
  },
} satisfies Record<LabExportInput["scope"][number], (view: PublishedLabRecords, data: LabExportDocument["data"]) => number>;

function chunkedFiles(files: RuntimeWritableFileSession): CandidatePreparationFiles {
  return { createExclusive: files.createExclusive.bind(files), openExisting: files.openExisting.bind(files),
    read: files.read.bind(files), close: files.close.bind(files), sync: files.sync.bind(files),
    async appendFull(handle, { bytes, expected_offset }) {
      for (let offset = 0; offset < bytes.length;) {
        const chunk = bytes.subarray(offset, offset + 1_048_576), start = expected_offset + offset;
        const result = await files.appendFull(handle, { bytes: chunk, expected_offset: start });
        if (result.status === FileStatus.Fault) return result;
        if (result.value.start_offset !== start || result.value.end_offset !== start + chunk.length) throw new Error("Export file offset mismatch.");
        offset += chunk.length;
      }
      return { status: FileStatus.Ok, value: { start_offset: expected_offset, end_offset: expected_offset + bytes.length } };
    } };
}

export class RuntimeLabExports implements LabExportStore {
  private readonly identity: LabExportReceipt["data_identity"];
  constructor(private readonly files: RuntimeWritableFileSession, private readonly writer: AuthoritativeJournalStore, identity: RuntimeDirectoryIdentity,
    private readonly limits: () => { import_bytes: number; import_records: number }) {
    this.identity = { volume_id: identity.volume_id, directory_file_id: identity.directory_file_id };
  }
  async prepare(export_id: string, { scope, format }: LabExportInput, view: PublishedLabRecords): Promise<QueryResult<PreparedLabExport>> {
    const data: LabExportDocument["data"] = {}, meta = { schema_version: 1 as const, export_id, data_identity: this.identity, scope };
    const { import_records, import_bytes } = this.limits();
    const count = scope.reduce((sum, section) => sum + sections[section](view, data), 0);
    if (count > import_records) return rejected(ApiErrorCode.ValidationFailed, "导出记录数超过配置上限。");
    try {
      const baseline = Buffer.from(canonicalJson({ ...meta, data }, { max_bytes: import_bytes, max_depth: 64 }));
      const file = await encoders[format](meta, data, baseline);
      if (file.bytes.length > import_bytes) return rejected(ApiErrorCode.ValidationFailed, "导出文件超过配置的字节上限。");
      return { status: QueryStatus.Ok, data: file };
    } catch { return rejected(ApiErrorCode.ValidationFailed, "现场数据无法在配置的字节上限内导出。"); }
  }
  private async rollback(files: readonly FileReference[]) {
    const failed: string[] = [];
    for (const file of files) {
      const result = await this.files.removeVerified(file);
      if (result.status === FileStatus.Fault) failed.push(file.path);
    }
    return failed.length ? { code: ApiErrorCode.StorageUnavailable, message: "导出未登记，部分文件未能回收。", details: { paths: failed } } : null;
  }
  async save({ receipt, bytes, baseline }: PreparedLabExport, correlation: LabExportDraft["correlation"], authorized: () => boolean) {
    if (!authorized()) return null;
    const publisher = new AtomicFilePublisher(chunkedFiles(this.files), { read_chunk_bytes: 65_536, max_file_bytes: this.limits().import_bytes });
    const parts = [{ path: pathOf(receipt.export_id, receipt.format), bytes }];
    if (receipt.format === LabFileFormat.Xlsx) parts.push({ path: pathOf(receipt.export_id, LabFileFormat.Json), bytes: baseline });
    const saved: FileReference[] = [];
    for (const part of parts) {
      const result = await publisher.prepare(part.path, part.bytes);
      if (result.status !== CandidatePreparationStatus.Prepared) {
        if (result.candidate_state === CandidateCreationState.Created) saved.push({ path: part.path, ...reference(part.bytes) });
        return this.rollback(saved);
      }
      saved.push(result.reference);
    }
    const outcome = await this.writer.recordLabExport({ event_type: JournalEventType.LabDataExported, correlation, payload: receipt }, authorized);
    if (outcome.status === WriteStatus.Rejected) return await this.rollback(saved) ?? outcome;
    return outcome;
  }
  private registered(id: string): QueryResult<LabExportReceipt> {
    const receipt = this.writer.readLabExport(id);
    if (!receipt) return rejected(ApiErrorCode.NotFound, "未找到已登记的导出。");
    if (receipt.data_identity.volume_id !== this.identity.volume_id || receipt.data_identity.directory_file_id !== this.identity.directory_file_id) {
      return rejected(ApiErrorCode.PreconditionFailed, "导出属于其他运行目录。");
    }
    return { status: QueryStatus.Ok, data: receipt };
  }
  async read(id: string): Promise<QueryResult<LabExportFile>> {
    const entry = this.registered(id);
    if (entry.status === QueryStatus.Rejected) return entry;
    const receipt = entry.data, result = await this.verified(pathOf(id, receipt.format), receipt);
    return result.status === QueryStatus.Rejected ? result : { status: QueryStatus.Ok, data: { bytes: result.data, receipt } };
  }
  decodeWorkbook(bytes: Uint8Array, audit: LabWorkbookAudit, recordLimit: number) {
    return decodeLabWorkbook(bytes, audit, recordLimit, id => this.readBaseline(id, LabFileFormat.Xlsx));
  }
  async readBaseline(id: string, format?: LabFileFormat): Promise<QueryResult<Uint8Array>> {
    const entry = this.registered(id);
    if (entry.status === QueryStatus.Rejected) return entry;
    const receipt = entry.data;
    if (format && format !== receipt.format) return rejected(ApiErrorCode.ValidationFailed, "文件格式与导出登记不符。");
    return this.verified(pathOf(id, LabFileFormat.Json), receipt.format === LabFileFormat.Xlsx ? receipt.baseline : receipt);
  }
  private async verified(path: string, ref: Pick<FileReference, "byte_length" | "sha256">): Promise<QueryResult<Uint8Array>> {
    try {
      const bytes = await readBoundedFile(this.files, path, ref.byte_length);
      if (bytes.length === ref.byte_length && digest(bytes) === ref.sha256) return { status: QueryStatus.Ok, data: bytes };
    } catch { return rejected(ApiErrorCode.StorageUnavailable, "无法读取导出原件。"); }
    return rejected(ApiErrorCode.StorageUnavailable, "导出原件与登记摘要不一致。");
  }
}
