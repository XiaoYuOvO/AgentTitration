import { createHash } from "node:crypto";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { LabExportDocument, LabExportDraft, LabExportInput, LabExportReceipt } from "../../../../contracts/src/lab-data-export.js";
import { ApiErrorCode, type RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../../contracts/src/service-requests.js";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
import type { LabExportStore, PreparedLabExport } from "../../application/service-lab-export.js";
import { FileStatus } from "../../ports/platform.js";
import { AtomicFilePublisher, CandidatePreparationStatus, type CandidatePreparationFiles } from "../persistence/candidate-file.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { readBoundedFile } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

const pathOf = (id: string) => "artifacts/exports/" + id.toLowerCase() + ".json";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

const sections = {
  [LabDataSchemaName.Drugs]: (view, data) => (data.drugs = view.drugs.rows).length,
  [LabDataSchemaName.Batches]: (view, data) => (data.batches = view.batches.rows).length,
  [LabDataSchemaName.Inventory]: (view, data) => (data.inventory = view.inventory.rows).length,
  [LabDataSchemaName.Sources]: (view, data) => (data.sources = view.sources.rows).length,
  [LabDataSchemaName.Layout]: (view, data) => {
    const layout = data.layout = view.layout.record;
    return 1 + layout.targets.length + layout.camera_positions.length + layout.waste_positions.length + Object.keys(layout.fixed_source_bindings).length;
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
    private readonly limits: { import_bytes: number; import_records: number }) {
    this.identity = { volume_id: identity.volume_id, directory_file_id: identity.directory_file_id };
  }
  prepare(export_id: string, { scope, format }: LabExportInput, view: PublishedLabRecords): QueryResult<PreparedLabExport> {
    const data: LabExportDocument["data"] = {}, meta = { schema_version: 1 as const, export_id, data_identity: this.identity, scope };
    const count = scope.reduce((sum, section) => sum + sections[section](view, data), 0);
    if (count > this.limits.import_records) return rejected(ApiErrorCode.ValidationFailed, "导出记录数超过配置上限。");
    try {
      const bytes = Buffer.from(canonicalJson({ ...meta, data }, { max_bytes: this.limits.import_bytes, max_depth: 64 }));
      return { status: QueryStatus.Ok, data: { bytes, receipt: { ...meta, format, sha256: digest(bytes), byte_length: bytes.length } } };
    } catch { return rejected(ApiErrorCode.ValidationFailed, "现场数据无法在配置的字节上限内编码为 JSON。"); }
  }
  async save({ receipt, bytes }: PreparedLabExport, correlation: LabExportDraft["correlation"], authorized: () => boolean) {
    if (!authorized()) return null;
    const publisher = new AtomicFilePublisher(chunkedFiles(this.files), { read_chunk_bytes: 65_536, max_file_bytes: this.limits.import_bytes });
    const saved = await publisher.prepare(pathOf(receipt.export_id), bytes);
    if (saved.status !== CandidatePreparationStatus.Prepared) return null;
    const outcome = await this.writer.recordLabExport({ event_type: JournalEventType.LabDataExported, correlation, payload: receipt }, authorized);
    if (outcome.status === WriteStatus.Rejected) await this.files.removeVerified(saved.reference);
    return outcome;
  }
  async read(id: string): Promise<QueryResult<Uint8Array>> {
    const receipt = this.writer.readLabExport(id);
    if (!receipt) return rejected(ApiErrorCode.NotFound, "未找到已登记的导出。");
    if (receipt.data_identity.volume_id !== this.identity.volume_id || receipt.data_identity.directory_file_id !== this.identity.directory_file_id) {
      return rejected(ApiErrorCode.PreconditionFailed, "导出属于其他运行目录。");
    }
    try {
      const bytes = await readBoundedFile(this.files, pathOf(receipt.export_id), receipt.byte_length);
      if (bytes.length === receipt.byte_length && digest(bytes) === receipt.sha256) return { status: QueryStatus.Ok, data: bytes };
    } catch { return rejected(ApiErrorCode.StorageUnavailable, "无法读取导出原件。"); }
    return rejected(ApiErrorCode.StorageUnavailable, "导出原件与登记摘要不一致。");
  }
}
