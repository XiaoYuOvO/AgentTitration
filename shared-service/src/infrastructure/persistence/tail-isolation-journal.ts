import { Type } from "@sinclair/typebox";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { TailQuarantineEvidenceSchema, TailQuarantinePayloadSchema } from "../../../../contracts/src/tail-quarantine.js";
import type { TailQuarantineDraft, TailQuarantineEvidence } from "../../../../contracts/src/tail-quarantine.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { JournalBoundary } from "./journal-codec.js";
import type { SourceEvidence } from "./source-evidence-types.js";

const validateEvidence = createValidator(Type.Array(TailQuarantineEvidenceSchema));
const validatePayload = createValidator(TailQuarantinePayloadSchema);
function validEvidence(evidence: TailQuarantineEvidence): boolean {
  if (evidence.source_byte_length !== evidence.valid_prefix_bytes + evidence.tail_byte_length) return false;
  return evidence.valid_prefix_bytes === 0
    ? evidence.last_record_seq === evidence.first_record_seq - 1
    : evidence.last_record_seq >= evidence.first_record_seq;
}
function evidenceMatches(a: TailQuarantineEvidence, b: TailQuarantineEvidence): boolean {
  return a.evidence_id === b.evidence_id && a.segment_id === b.segment_id &&
    a.first_record_seq === b.first_record_seq && a.last_record_seq === b.last_record_seq &&
    a.source_byte_length === b.source_byte_length && a.valid_prefix_bytes === b.valid_prefix_bytes && a.tail_byte_length === b.tail_byte_length;
}
export function tailIsolationEvidence(evidence: SourceEvidence): TailQuarantineEvidence {
  return { evidence_id: evidence.evidence_id, segment_id: evidence.segment_id,
    source_byte_length: evidence.source_byte_length, source_sha256: evidence.source_sha256,
    first_record_seq: evidence.first_record_seq, prev_record_hash: evidence.prev_record_hash,
    valid_prefix_bytes: evidence.valid_prefix_bytes, last_record_seq: evidence.last_record_seq, last_record_hash: evidence.last_record_hash,
    tail_byte_length: evidence.tail_byte_length, tail_sha256: evidence.tail_sha256 };
}
export class TailQuarantineJournalState {
  private readonly evidence = new Map<string, TailQuarantineEvidence>();
  private readonly receipts = new Map<string, DurableReceipt>();

  constructor(input: readonly TailQuarantineEvidence[] = []) {
    this.include(input);
  }
  include(input: readonly TailQuarantineEvidence[]): void {
    const checked = validateEvidence(structuredClone(input));
    if (!checked.valid) throw new Error("Invalid tail isolation evidence context.");
    for (const evidence of checked.value) {
      if (this.evidence.has(evidence.evidence_id) || !validEvidence(evidence)) throw new Error("Invalid or duplicate tail isolation evidence.");
      this.evidence.set(evidence.evidence_id, Object.freeze(evidence));
    }
  }
  get pending(): number { return this.evidence.size - this.receipts.size; }
  receipt(evidence_id: string): DurableReceipt | null { return this.receipts.get(evidence_id) ?? null; }
  requireRecordedBefore(record_seq: number): void {
    for (const evidence of this.evidence.values()) {
      if (evidence.last_record_seq < record_seq && !this.receipts.has(evidence.evidence_id)) throw new Error("A prior tail isolation record is missing.");
    }
  }
  fork(): TailQuarantineJournalState {
    const copy = new TailQuarantineJournalState([...this.evidence.values()]);
    for (const [id, receipt] of this.receipts) copy.receipts.set(id, Object.freeze({ ...receipt }));
    return copy;
  }
  prepare(evidence_id: string, previous: JournalBoundary): { draft: TailQuarantineDraft; publish: (receipt: DurableReceipt) => void } | null {
    const evidence = this.evidence.get(evidence_id);
    if (!evidence || this.receipts.has(evidence_id) || previous.record_seq < evidence.last_record_seq) return null;
    const draft: TailQuarantineDraft = { event_type: JournalEventType.TailIsolated, correlation: {},
      payload: { evidence: structuredClone(evidence), previous_boundary: { record_seq: previous.record_seq, record_hash: previous.record_hash } } };
    return { draft, publish: receipt => { this.receipts.set(evidence_id, Object.freeze({ ...receipt })); } };
  }
  replay(payload: unknown, receipt: DurableReceipt): void {
    const checked = validatePayload(payload);
    if (!checked.valid) throw new Error("Invalid tail isolation payload.");
    const prepared = this.prepare(checked.value.evidence.evidence_id, checked.value.previous_boundary);
    if (!prepared || !evidenceMatches(prepared.draft.payload.evidence, checked.value.evidence))
      throw new Error("Tail isolation evidence is undeclared, changed or already recorded.");
    prepared.publish(receipt);
  }
}
