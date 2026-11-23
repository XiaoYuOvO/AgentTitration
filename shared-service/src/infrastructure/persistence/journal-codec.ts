import { compactRecord, expandCompact, isCompact, validateCompact, type EntityDeltaSources } from "./journal-entity-delta.js";
import { createHash } from "node:crypto";
import type { Correlation, JournalRecord } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { canonicalJson, DEFAULT_JSON_LIMITS } from "./canonical-json.js";
import type { JsonLimits } from "./canonical-json.js";

export const GENESIS_HASH = "0".repeat(64);
export type RecordData = JournalRecord<{ event_type: JournalEventType; correlation: Correlation; payload: object }>;
export abstract class JournalEventValidator<E extends JournalEventType = JournalEventType> {
  abstract readonly event_type: E;
  abstract validate(input: unknown): ValidationResult<RecordData & Readonly<{ event_type: E }>>;
}
export type JournalEventValidators<E extends JournalEventType> = { readonly [K in E]: JournalEventValidator<K> };
export type JournalBoundary = Readonly<{ record_seq: number; record_hash: string }>;
export type RecordMetadata = Readonly<{
  record_seq: number; event_id: string; recorded_at: string;
  service_instance_id: string; segment_id: string; prev_record_hash: string;
}>;
export type EncodedRecord = Readonly<{ record: RecordData; bytes: Uint8Array }>;

function object(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function rejectDuplicateKeys(text: string): void {
  const stack: (Set<string> | null)[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "{") stack.push(new Set());
    else if (char === "[") stack.push(null);
    else if (char === "}" || char === "]") stack.pop();
    else if (char === '"') {
      const start = index;
      index += 1;
      while (index < text.length && text[index] !== '"') {
        if (text[index] === "\\") index += 1;
        index += 1;
      }
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next] ?? "")) next += 1;
      if (text[next] === ":") {
        const key: unknown = JSON.parse(text.slice(start, index + 1));
        const keys = stack.at(-1);
        if (typeof key !== "string" || !keys) throw new Error("Invalid JSON object key.");
        if (keys.has(key)) throw new Error("Duplicate JSON object key.");
        keys.add(key);
      }
    }
  }
}

export function validateBoundary(boundary: JournalBoundary): void {
  if (!Number.isSafeInteger(boundary.record_seq) || boundary.record_seq < 0
    || typeof boundary.record_hash !== "string" || boundary.record_hash.length !== 64
    || /[^0-9a-f]/.test(boundary.record_hash)
    || (boundary.record_seq === 0 && boundary.record_hash !== GENESIS_HASH)) {
    throw new Error("Invalid journal boundary.");
  }
}

export class JournalCodec {
  private readonly validators: ReadonlyMap<string, JournalEventValidator>;
  private readonly limits: JsonLimits;

  constructor(validators: ReadonlyMap<string, JournalEventValidator>, limits: JsonLimits = DEFAULT_JSON_LIMITS) {
    canonicalJson(null, limits);
    this.validators = new Map(validators);
    this.limits = { ...limits };
  }

  snapshotDraft(draft: unknown): unknown {
    const copy: unknown = JSON.parse(canonicalJson(draft, this.limits));
    if (!object(copy) || Object.keys(copy).length !== 3
      || !("event_type" in copy) || !("correlation" in copy) || !("payload" in copy)) {
      throw new Error("Journal draft must contain only event_type, correlation and payload.");
    }
    return copy;
  }

  encode(draft: unknown, metadata: RecordMetadata): EncodedRecord {
    const copy = this.snapshotDraft(draft);
    return this.encodeTrusted(copy, metadata);
  }

  encodeTrusted(copy: unknown, metadata: RecordMetadata, sources?: EntityDeltaSources): EncodedRecord {
    if (!object(copy)) throw new Error("Invalid journal draft.");
    const candidate = { ...copy, ...metadata, schema_version: 1, record_hash: GENESIS_HASH };
    const validated = this.validate(candidate);
    const stored = sources ? compactRecord(validated, sources) : validated;
    const record = { ...stored, record_hash: this.hash(stored) };
    const bytes = Buffer.from(`${canonicalJson(record, this.limits)}\n`, "utf8");
    if (bytes.length > this.limits.max_bytes) throw new Error("Journal record byte limit exceeded.");
    return { record, bytes };
  }

  verifyLine(line: Uint8Array, previous: JournalBoundary): RecordData {
    validateBoundary(previous);
    if (line.length > this.limits.max_bytes || line.length === 0 || line.at(-1) !== 10) {
      throw new Error("Journal line exceeds its limit or lacks LF.");
    }
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line.subarray(0, -1));
    if (text.includes("\n")) throw new Error("Expected one complete journal line.");
    rejectDuplicateKeys(text);
    const parsed: unknown = JSON.parse(text);
    const record = object(parsed) && isCompact({ payload: parsed.payload }) ? validateCompact(parsed) : this.validate(parsed);
    if (!this.validators.has(record.event_type)) throw new Error("Unsupported journal event type.");
    if (previous.record_seq === Number.MAX_SAFE_INTEGER || record.record_seq !== previous.record_seq + 1) {
      throw new Error("Journal sequence discontinuity.");
    }
    if (record.prev_record_hash !== previous.record_hash) throw new Error("Journal predecessor mismatch.");
    if (record.record_hash !== this.hash(record)) throw new Error("Journal record hash mismatch.");
    return record;
  }

  expand(record: RecordData, sources: EntityDeltaSources): RecordData {
    return isCompact(record) ? this.validate(expandCompact(record, sources)) : record;
  }

  private validate(input: unknown): RecordData {
    if (!object(input) || typeof input["event_type"] !== "string") throw new Error("Missing journal event type.");
    const validator = this.validators.get(input["event_type"]);
    if (!validator) throw new Error("No closed validator for journal event type.");
    const result = validator.validate(input);
    if (!result.valid) throw new Error(`Invalid journal record: ${result.issues.map((issue) => issue.path).join(", ")}`);
    return result.value;
  }

  private hash(record: RecordData): string {
    const unsigned = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "record_hash"));
    return createHash("sha256").update(canonicalJson(unsigned, this.limits), "utf8").digest("hex");
  }
}
