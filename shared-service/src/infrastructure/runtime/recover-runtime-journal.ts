import { randomUUID } from "node:crypto";
import { Uuid } from "../../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { verifyActiveJournal } from "../persistence/verify-active-journal.js";
import { FileOpenMode, FileStatus, PublicationStatus } from "../../ports/platform.js";
import type { FileHandle, PlatformFault } from "../../ports/platform.js";
import { FileSessionOp } from "../platform/file-session-protocol.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { PublicationView } from "../persistence/publication-types.js";
import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { createSimulationJournalCodec } from "../persistence/simulation-journal-codec.js";
import { publishRecoveryPublication } from "../persistence/tail-publication.js";
import type { PreparedRecoveryPublication } from "../persistence/tail-publication-types.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";
import { publishedLabCatalog } from "./runtime-lab-catalog.js";
import { loadRegisteredVisionModels } from "./runtime-model-registration.js";
import { loadRuntimeConfiguration } from "./runtime-configuration.js";
import type { RuntimeConfiguration } from "./runtime-configuration.js";
import { prepareRuntimeRecoverySource } from "./runtime-recovery-source.js";
import { captureArtifactCleanup } from "./runtime-vision-artifacts.js";
import { RuntimeJournalRetention } from "./runtime-journal-retention.js";
import { RetainedJournalHistory } from "../persistence/retention-archive.js";
import { RuntimeRecoveryCode, RuntimeRecoveryFailure, RuntimeRecoveryPhase, RuntimeRecoveryStatus } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryFiles, RuntimeRecoveryInput, RuntimeRecoveryResult } from "./runtime-recovery-types.js";

import type { RuntimeJournalArchives } from "./runtime-journal-archives.js";

const validateUuid = createValidator(Uuid);
function validateRecoveryInput(input: RuntimeRecoveryInput): void {
  const { service_instance_id, storage_epoch } = input;
  if (!validateUuid(service_instance_id).valid || !Number.isSafeInteger(storage_epoch) || storage_epoch < 1 || storage_epoch >= Number.MAX_SAFE_INTEGER) {
    throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.InvalidInput);
  }
}
class RuntimeJournalRecovery {
  private phase = RuntimeRecoveryPhase.Validate;
  private handle: FileHandle | null = null;
  private readonly history = new RetainedJournalHistory();
  private readonly input: RuntimeRecoveryInput;
  constructor(private readonly files: RuntimeRecoveryFiles, input: RuntimeRecoveryInput, private readonly archives?: RuntimeJournalArchives) { this.input = { ...input }; }
  async run(): Promise<RuntimeRecoveryResult> {
    try {
      validateRecoveryInput(this.input);
      const { storage_epoch } = this.input;
      this.phase = RuntimeRecoveryPhase.Credentials;
      const authority = this.input.authority ?? await verifyRuntimeCredentials(this.files);
      this.phase = RuntimeRecoveryPhase.Configuration;
      const base = await loadRuntimeConfiguration(this.files), path = base.config.vision.model_directory;
      const configuration = path === null ? base : { ...base, resources: { ...base.resources, models: await loadRegisteredVisionModels(this.files, path) } };
      const prepared = await this.prepare(configuration);
      this.phase = RuntimeRecoveryPhase.Publish;
      const published = await publishRecoveryPublication(prepared, this.files, storage_epoch);
      if (published.status !== PublicationStatus.Published) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.PublicationFailed, { publication: published });
      const retention = new RuntimeJournalRetention(this.files, published.reader, this.history, this.archives);
      const writer = await this.openWriter(prepared.publication, published.reader, configuration.config, retention);
      if (!writer.matchesVisionProjectBaseline(configuration.resources.projects)) {
        throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.ValidationFailed);
      }
      const receipt = await this.commit(writer, prepared.publication);
      await this.verify(prepared.publication, receipt);
      await writer.maintainRetention(); this.handle = writer.activeHandle();
      if (writer.status().fault) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.WriteFailed, { write_result: writer.status().fault! });
      const handle = this.handle; this.handle = null;
      return { status: RuntimeRecoveryStatus.Ready, configuration, authority, publication: structuredClone(retention.publication ?? prepared.publication),
        receipt: writer.status().last_durable_boundary ?? receipt, writer, handle };
    } catch (cause) { return this.failed(cause); }
  }
  private async prepare(configuration: RuntimeConfiguration): Promise<PreparedRecoveryPublication> {
    this.phase = RuntimeRecoveryPhase.Read;
    const reader = new PublishedJournalReader(this.files, this.input.storage_epoch, this.history), loaded = await reader.read();
    if (loaded.status === PublicationReadStatus.Rejected) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.ReadFailed, { read_error: loaded.error });
    const shared = configuration.snapshot.layout.layout_id.toLowerCase() === configuration.catalog.layout.record.layout_id.toLowerCase();
    try { publishedLabCatalog(configuration.catalog, reader.readLabCatalog(), shared ? id => reader.readInventory(id) : undefined); }
    catch (cause) { throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.ValidationFailed, {}, { cause }); }
    const device = reader.readDevice(configuration.config.data.simulation_device_id)?.value, snapshot = configuration.snapshot;
    if (!device || device.mock === snapshot.hardware_verified || (this.input.field !== undefined && this.input.field !== snapshot.hardware_verified)
      || (!device.mock && (!snapshot.hardware_verified || device.snapshot_hash !== snapshot.content_hash
        || device.device_id !== snapshot.device_id || snapshot.instance_id !== configuration.config.serial.device_instance_id))
      || (!shared && !snapshot.sources.every(source => reader.readInventory(source.source_id)?.value.batch_id === source.batch_id))) {
      throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.ValidationFailed);
    }
    this.phase = RuntimeRecoveryPhase.Directories;
    for (const path of ["journal/publications", "journal/generations"]) {
      const directory = await this.files.ensureDirectory(path);
      if (directory.status === FileStatus.Fault) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.FileFailed, { platform_fault: directory.error });
    }
    this.phase = RuntimeRecoveryPhase.Prepare;
    const generation_id = randomUUID();
    const result = await prepareRuntimeRecoverySource(loaded.status, { files: this.files, reader, loaded, targets: { generation_id,
      generation_path: `journal/generations/${generation_id}.json`, active_segment_id: randomUUID(),
      active_segment_path: `journal/recovered-${generation_id}.jsonl`, publication_candidate_path: `journal/publications/.candidate-${randomUUID()}.json` } });
    if (result.status !== CandidatePreparationStatus.Prepared) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.CandidateFailed, { preparation: result });
    return result;
  }
  private async openWriter(publication: PublicationView, reader: PublishedJournalReader, config: RuntimeConfiguration["config"], retention: RuntimeJournalRetention): Promise<AuthoritativeJournalStore> {
    this.phase = RuntimeRecoveryPhase.Open;
    const segment = publication.generation.active_segment, opened = await this.files.openExisting(segment.path, FileOpenMode.Append);
    if (opened.status === FileStatus.Fault) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.FileFailed, { platform_fault: opened.error });
    this.handle = opened.value;
    return new AuthoritativeJournalStore({ files: this.files, handle: opened.value, codec: createSimulationJournalCodec(),
      service_instance_id: this.input.service_instance_id, segment_id: segment.segment_id, storage_epoch: this.input.storage_epoch,
      initial_offset: 0, last_durable_boundary: reader.status().last_verified_boundary, enable_simulation_commits: true,
      recovery_source: reader.recoverySource(), generation: publication.generation, rollover: retention.rollover.bind(retention),
      ...(this.archives && { closedSegmentsPublished: this.archives.schedule.bind(this.archives) }),
      retention: { get days() { return config.persistence.detail_retention_days; }, captureArtifacts: rows => captureArtifactCleanup(this.files, rows),
        withLogRead: retention.withLogRead.bind(retention), compact: retention.compact.bind(retention), archived: retention.archived.bind(retention), retryCleanup: retention.retryCleanup.bind(retention) },
      ...(this.input.recorded_at ? { recorded_at: this.input.recorded_at } : {}) });
  }
  private async commit(writer: AuthoritativeJournalStore, publication: PublicationView): Promise<DurableReceipt> {
    this.phase = RuntimeRecoveryPhase.Maintenance;
    for (const evidence of publication.generation.source_evidence) {
      const saved = await writer.recordTailQuarantine(evidence.evidence_id);
      if (saved.status !== WriteStatus.Durable) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.WriteFailed, { write_result: saved });
    }
    this.phase = RuntimeRecoveryPhase.Commit;
    const recovered = await writer.commitRecovery({ recovery_event_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() });
    if (recovered.status !== WriteStatus.Durable) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.WriteFailed, { write_result: recovered });
    return recovered.receipt;
  }
  private async verify(publication: PublicationView, receipt: DurableReceipt): Promise<void> {
    this.phase = RuntimeRecoveryPhase.Verify;
    try { await verifyActiveJournal(this.files, publication.generation.active_segment, receipt); }
    catch (cause) { throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.VerificationFailed,
      cause instanceof JournalReadFailure ? { read_fault: cause.detail } : {}, { cause }); }
  }
  private async failed(cause: unknown): Promise<Extract<RuntimeRecoveryResult, { status: RuntimeRecoveryStatus.Failed }>> {
    let close_fault: PlatformFault | null = null;
    if (this.handle) {
      try { const closed = await this.files.close(this.handle); if (closed.status === FileStatus.Fault) close_fault = closed.error; }
      catch { close_fault = { operation: FileSessionOp.Close, phase: FileSessionOp.Close, code: RuntimeRecoveryCode.UnexpectedFailure,
        message: "Recovery file close threw.", platform_code: null, write_outcome: WriteOutcome.Uncertain }; }
    }
    return { status: RuntimeRecoveryStatus.Failed, phase: this.phase,
      code: cause instanceof RuntimeRecoveryFailure ? cause.code : this.phase === RuntimeRecoveryPhase.Credentials || this.phase === RuntimeRecoveryPhase.Configuration
        ? RuntimeRecoveryCode.ValidationFailed : RuntimeRecoveryCode.UnexpectedFailure,
      detail: cause instanceof RuntimeRecoveryFailure ? cause.detail : cause instanceof JournalReadFailure ? { read_fault: cause.detail } : {}, close_fault, cause };
  }
}
export function recoverRuntimeJournal(files: RuntimeRecoveryFiles, input: RuntimeRecoveryInput, archives?: RuntimeJournalArchives): Promise<RuntimeRecoveryResult> {
  return new RuntimeJournalRecovery(files, input, archives).run();
}
