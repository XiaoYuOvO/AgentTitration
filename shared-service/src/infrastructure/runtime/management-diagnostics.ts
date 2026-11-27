import { createHash } from "node:crypto";
import { createValidator } from "../../../../contracts/src/validation.js";
import { DiagnosticSnapshotIssue, ManagementDiagnosticsSchema, type ManagementDiagnostics, type ManagementIncident } from "../../../../contracts/src/management-incidents.js";
import { DiagnosticView, type StorageDiagnostic } from "../../../../contracts/src/storage-fault-diagnostics.js";
import type { RuntimeFailure } from "../../../../contracts/src/runtime-failures.js";
import { FileStatus } from "../../ports/platform.js";
import type { ManagementDiagnosticsPort } from "../../ports/management-diagnostics.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { isPublicationFileMissing, readBoundedFile } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

const limit = 128 * 1024, validate = createValidator(ManagementDiagnosticsSchema);
const slot = (n: number) => `diagnostics/incidents-${n % 2}.json`;
async function readSlot(files: JournalReadPort, n: number) {
  try { return await readBoundedFile(files, slot(n), limit); }
  catch (error) { if (isPublicationFileMissing(error)) return null; throw error; }
}
export async function savedManagementDiagnostics(files: JournalReadPort): Promise<ManagementDiagnostics | null> {
  let latest: ManagementDiagnostics | null = null, invalid = false;
  for (const n of [0, 1]) {
    try {
      const bytes = await readSlot(files, n);
      if (!bytes) continue;
      const checked = validate(JSON.parse(bytes.toString("utf8")));
      if (!checked.valid || checked.value.revision % 2 !== n) { invalid = true; continue; }
      if (!latest || latest.revision < checked.value.revision) latest = checked.value;
    } catch { invalid = true; }
  }
  if (!latest && invalid) throw new Error("两个补充诊断槽均无可读快照。请检查运行目录文件权限及诊断快照。");
  return latest;
}
export class RuntimeManagementDiagnostics implements ManagementDiagnosticsPort {
  private readonly incidents: ManagementIncident[];
  private dropped: number;
  private revision: number;
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  private stopping = false;
  private version = 0;
  private savedVersion = 0;
  private issue: DiagnosticSnapshotIssue | undefined;
  private constructor(private readonly files: RuntimeWritableFileSession, private readonly storage: () => StorageDiagnostic | null,
    private readonly failures: () => RuntimeFailure[], private readonly instance: string, saved: ManagementDiagnostics | null) {
    this.incidents = saved?.incidents ?? []; this.dropped = saved?.dropped ?? 0; this.revision = saved?.revision ?? 0;
  }
  static async open(files: RuntimeWritableFileSession, storage: () => StorageDiagnostic | null, failures: () => RuntimeFailure[], instance: string) {
    const saved = await savedManagementDiagnostics(files).catch(() => null);
    return new RuntimeManagementDiagnostics(files, storage, failures, instance, saved);
  }
  record(incident: ManagementIncident) {
    this.incidents.push(incident);
    if (this.incidents.length > 64) { this.incidents.shift(); this.dropped++; }
    this.changed();
  }
  changed() {
    this.version++;
    this.schedule();
  }
  private schedule() {
    if (this.timer || this.stopping) return;
    this.timer = setTimeout(() => {
      const version = this.version;
      this.writing = this.writing.then(() => this.save()).finally(() => {
        this.timer = undefined;
        if (this.version !== version) this.schedule();
      });
    }, 1000);
    this.timer.unref();
  }
  snapshot(includeIssue = true): ManagementDiagnostics {
    return { saved_at: new Date().toISOString(), service_instance_id: this.instance, revision: this.revision, incidents: [...this.incidents], dropped: this.dropped,
      storage: this.storage(), runtime_failures: this.failures(), ...(includeIssue && this.issue && { snapshot_problem: this.issue }) };
  }
  async close() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.writing;
    await this.save(true);
  }
  private async save(final = false) {
    try {
      const version = this.version, snapshot = this.snapshot(false);
      if (this.savedVersion === version && !(final && snapshot.storage?.view === DiagnosticView.Records && (snapshot.storage.fault || snapshot.storage.unpersisted_records))) return;
      const revision = this.revision + 1, path = slot(revision);
      const bytes = Buffer.from(JSON.stringify({ ...snapshot, revision }) + "\n");
      if (bytes.length > limit) { this.issue = DiagnosticSnapshotIssue.Capacity; return; }
      if ((await this.files.ensureDirectory("diagnostics")).status !== FileStatus.Ok) { this.issue = DiagnosticSnapshotIssue.SlotUnavailable; return; }
      const previous = await readSlot(this.files, revision);
      if (previous && (await this.files.removeVerified({ path, byte_length: previous.length, sha256: createHash("sha256").update(previous).digest("hex") })).status !== FileStatus.Ok) {
        this.issue = DiagnosticSnapshotIssue.SlotUnavailable; return;
      }
      const prepared = await new AtomicFilePublisher(this.files).prepare(path, bytes);
      if (prepared.status === CandidatePreparationStatus.Prepared) {
        this.revision = revision; this.savedVersion = version; this.issue = undefined;
      } else this.issue = DiagnosticSnapshotIssue.WriteFailed;
    } catch { this.issue = DiagnosticSnapshotIssue.SlotUnavailable; }
  }
}
