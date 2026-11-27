import { NativeOperation } from "../../../../contracts/src/device.js";
import { WriteRejectionCode } from "../../../../contracts/src/journal.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteStatus, SavedObservationStatus } from "../../../../contracts/src/journal.js";
import { createHash, randomUUID } from "node:crypto";
import type { Correlation, DurableReceipt, FactDraft, FactIdentity, SendIntentPayload, WriteResult } from "../../../../contracts/src/journal.js";
import type { SavedActionFact } from "../../application/actions/core/index.js";
import type { DeviceEvidence, DeviceSendPolicy, PreparedObservationResult, Registered, SendAuthorization } from "../../ports/device.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";

type Failure = Exclude<WriteResult, { status: WriteStatus.Durable }>;
type UnpersistedEvidence = DeviceEvidence | SendIntentPayload | FactDraft;
export type SavedObservationResult = Readonly<{ status: SavedObservationStatus.Saved; fact: SavedActionFact; receipt: DurableReceipt }> | Failure;
export type JournalDevicePolicyOptions = Readonly<{
  writer: Pick<AuthoritativeJournalStore, "recordFact" | "status"> & Partial<Pick<AuthoritativeJournalStore, "allowDeviceSend">>; service_instance_id: string; now?: () => number;
  onUnpersisted?: () => void;
}>;

export class JournalDevicePolicy implements DeviceSendPolicy {
  private readonly options: JournalDevicePolicyOptions;
  private readonly buffer: UnpersistedEvidence[] = [];
  private bytes = 0;
  private dropped = 0;
  private failure: Failure | null = null;

  constructor(options: JournalDevicePolicyOptions) { this.options = { ...options }; }

  authorization(operation?: NativeOperation): SendAuthorization {
    const storage = this.options.writer.status();
    const recoveryQuery = operation === NativeOperation.State || operation === NativeOperation.Ping;
    const motionBlocked = !recoveryQuery && operation !== NativeOperation.Halt && this.options.writer.allowDeviceSend?.() === false;
    return { mode: this.failure || storage.fault || motionBlocked ? SendAuthorizationMode.RestrictedStop : SendAuthorizationMode.Normal,
      storage_epoch: storage.storage_epoch };
  }

  async beforeSend(intent: SendIntentPayload, correlation: Correlation): Promise<WriteResult> {
    const result = await this.write({ event_type: JournalEventType.SendIntent, correlation: this.correlate(correlation,
      intent.operation_id, intent.communication_generation, intent.pico_request_id), payload: intent });
    if (result.status !== WriteStatus.Durable) this.retain(intent);
    return result;
  }

  recordUnpersisted(evidence: DeviceEvidence | SendIntentPayload): void { this.retain(evidence); }

  async recordRegistered(registered: Registered, correlation: Correlation): Promise<WriteResult> {
    const payload = this.identity(registered.operation_id, registered.communication_generation,
      registered.communication_generation, registered.pico_request_id, this.timestamp(), "registered");
    const draft: FactDraft = { event_type: JournalEventType.ProtocolRegistered, payload, correlation: this.correlate(correlation,
      registered.operation_id, registered.communication_generation, registered.pico_request_id) };
    const result = await this.write(draft);
    if (result.status !== WriteStatus.Durable) this.retain(draft);
    return result;
  }

  prepareObservation(evidence: DeviceEvidence, correlation: Correlation): PreparedObservationResult {
    if (evidence.operation_id === null || evidence.originating_communication_generation === null
      || evidence.communication_generation === null || evidence.pico_request_id === null) {
      const failure: Failure = { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation, message: "观测缺少完整操作关联。" };
      this.failure ??= failure; this.retain(evidence); return { prepared: false, failure };
    }
    const previous = this.failure ?? this.options.writer.status().fault;
    if (previous) { this.failure ??= previous; return { prepared: false, failure: previous }; }
    const digest = createHash("sha256").update(canonicalJson(evidence.observation)).digest("hex");
    const payload = { ...this.identity(evidence.operation_id, evidence.originating_communication_generation,
      evidence.communication_generation, evidence.pico_request_id, evidence.observed_at, digest), observation: structuredClone(evidence.observation) };
    const draft: FactDraft = { event_type: JournalEventType.DeviceObservation, payload, correlation: this.correlate(correlation,
      evidence.operation_id, evidence.originating_communication_generation, evidence.pico_request_id) };
    return { prepared: true, observation: { draft, payload } };
  }

  recordObservationWriteFailure(failure: Failure, drafts: readonly FactDraft[]): void {
    this.failure ??= failure;
    for (const draft of drafts) this.retain(draft);
  }

  async recordObservation(evidence: DeviceEvidence, correlation: Correlation): Promise<SavedObservationResult> {
    const result = this.prepareObservation(evidence, correlation);
    if (!result.prepared) return result.failure;
    const { draft, payload } = result.observation;
    const written = await this.write(draft);
    if (written.status !== WriteStatus.Durable) { this.retain(draft); return written; }
    return { status: SavedObservationStatus.Saved, receipt: written.receipt, fact: { ...payload, event_id: written.receipt.event_id } };
  }

  status() {
    const storage = this.options.writer.status();
    return { storage_epoch: storage.storage_epoch, fault: structuredClone(this.failure ?? storage.fault),
      unpersisted_records: this.buffer.length, unpersisted_bytes: this.bytes, dropped_records: this.dropped };
  }

  unpersistedEvidence(): readonly UnpersistedEvidence[] { return structuredClone(this.buffer); }

  private async write(draft: FactDraft): Promise<WriteResult> {
    const previous = this.failure ?? this.options.writer.status().fault;
    if (previous) { this.failure ??= previous; return previous; }
    const result = await this.options.writer.recordFact(draft);
    if (result.status !== WriteStatus.Durable) this.failure ??= result;
    return result;
  }

  private identity(operation_id: string, original: string, observed: string, pico_request_id: number,
    observed_at: string, suffix: string): FactIdentity {
    return { fact_key: `${this.options.service_instance_id}/${original}/${pico_request_id}/${operation_id}/${suffix}`,
      operation_id, originating_service_instance_id: this.options.service_instance_id,
      originating_communication_generation: original, observed_communication_generation: observed,
      pico_request_id, observed_at, evidence_id: randomUUID() };
  }

  private correlate(correlation: Correlation, operation_id: string, communication_generation: string, pico_request_id: number): Correlation {
    return { ...correlation, operation_id, communication_generation, pico_request_id };
  }

  private timestamp(): string { return new Date((this.options.now ?? Date.now)()).toISOString(); }

  private retain(evidence: UnpersistedEvidence): void {
    try {
      const bytes = Buffer.byteLength(JSON.stringify(evidence));
      if (this.buffer.length >= 128 || this.bytes + bytes > 1024 * 1024) { this.dropped += 1; return; }
      this.buffer.push(structuredClone(evidence)); this.bytes += bytes;
    } catch { this.dropped += 1; }
    finally { this.options.onUnpersisted?.(); }
  }
}
