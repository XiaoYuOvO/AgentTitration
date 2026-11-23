import { createHash } from "node:crypto";
import { labPartBytes, LabCommitDraftSchema, type LabCommitDraft, type LabPartRecord, type LabSealRecord } from "../../../../contracts/src/lab-data-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson, DEFAULT_JSON_LIMITS } from "./canonical-json.js";

const validatePayload = createValidator(LabCommitDraftSchema.properties.payload);
const limits = { ...DEFAULT_JSON_LIMITS, max_bytes: Number.MAX_SAFE_INTEGER };

export function* labCommitRecords(draft: LabCommitDraft) {
  const { correlation, payload } = draft;
  const text = canonicalJson(payload, limits);
  if (Buffer.byteLength(text) <= DEFAULT_JSON_LIMITS.max_bytes - 1024) {
    yield draft;
    return;
  }
  const bytes = Buffer.from(text);
  let index = 0;
  for (let offset = 0; offset < bytes.length; offset += labPartBytes) {
    yield { event_type: JournalEventType.LabDataPart, correlation, payload: { index, bytes: bytes.subarray(offset, offset + labPartBytes).toString("base64") } };
    index++;
  }
  yield { event_type: JournalEventType.LabDataSealed, correlation,
    payload: { part_count: index, byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } };
}

export class LabCommitParts {
  private readonly parts: Buffer[] = [];
  private last?: LabPartRecord;
  clear(): void { this.parts.length = 0; delete this.last; }

  private follows(record: LabPartRecord | LabSealRecord): boolean {
    const prior = this.last;
    return !!prior && record.record_seq === prior.record_seq + 1 && record.segment_id === prior.segment_id
      && record.service_instance_id === prior.service_instance_id && record.correlation.request_id === prior.correlation.request_id
      && record.correlation.purpose === prior.correlation.purpose;
  }

  add(record: LabPartRecord): void {
    const { index, bytes } = record.payload;
    if (index === 0) this.clear();
    else if (!this.follows(record) || this.parts.at(-1)?.length !== labPartBytes) throw new Error("Discontinuous catalog commit.");
    const chunk = Buffer.from(bytes, "base64");
    if (index !== this.parts.length || !chunk.length || chunk.length > labPartBytes || chunk.toString("base64") !== bytes) throw new Error("Invalid catalog part.");
    this.parts.push(chunk);
    this.last = record;
  }

  finish(record: LabSealRecord): LabCommitDraft["payload"] {
    const { byte_length, sha256, part_count } = record.payload;
    if (!this.follows(record) || part_count !== this.parts.length || byte_length !== (part_count - 1) * labPartBytes + this.parts.at(-1)!.length)
      throw new Error("Incomplete catalog commit.");
    const bytes = Buffer.concat(this.parts);
    this.clear();
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("Catalog commit digest mismatch.");
    const value = validatePayload(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (!value.valid) throw new Error("Invalid catalog commit payload.");
    return value.value;
  }
}
