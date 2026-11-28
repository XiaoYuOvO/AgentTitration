import { createFixtureJournalCodec } from "../fixtures/journal-codec.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { FileStatus, PublicationStatus } from "../../src/ports/platform.js";
import { WriteStatus, WriteOutcome } from "../../../contracts/src/journal.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RegisteredRecordSchema } from "../../../contracts/src/journal-schema.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { AtomicFilePort, FileHandle, FileResult, PlatformFault, PublicationResult } from "../../src/ports/platform.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { GENESIS_HASH, JournalCodec, validateBoundary } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";

const id = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const time = "2026-01-01T00:00:00Z";
const genesis = { record_seq: 0, record_hash: GENESIS_HASH };
const metadata = { record_seq: 1, prev_record_hash: GENESIS_HASH, event_id: id, recorded_at: time, service_instance_id: id, segment_id: id };
const validateRegistered = createValidator(RegisteredRecordSchema);
function codec(): JournalCodec {
  return createFixtureJournalCodec(new Map([[JournalEventType.ProtocolRegistered, validateRegistered]]));
}
function draft(): Extract<FactDraft, { event_type: JournalEventType.ProtocolRegistered }> {
  return {
    event_type: JournalEventType.ProtocolRegistered, correlation: { operation_id: id },
    payload: {
      fact_key: `${id}/registered`, operation_id: id,
      originating_service_instance_id: id, originating_communication_generation: id,
      observed_communication_generation: id, pico_request_id: 1, observed_at: time, evidence_id: id,
    },
  };
}
function fault(write_outcome: WriteOutcome = WriteOutcome.Uncertain): PlatformFault {
  return { operation: "file", phase: "write", code: "disk_full", platform_code: 112, message: "disk full", write_outcome };
}
class TestFiles implements AtomicFilePort {
  readonly handle: FileHandle = { id: Symbol("file") };
  bytes = Buffer.alloc(0);
  readonly calls: string[] = [];
  appendFault: PlatformFault | null = null;
  syncFault: PlatformFault | null = null;
  throwAppend = false;
  throwSync = false;
  offsetDelta = 0;
  waitForSync: Promise<void> | null = null;

  async createExclusive(): Promise<FileResult<FileHandle>> { return { status: FileStatus.Ok, value: this.handle }; }
  async openExisting(): Promise<FileResult<FileHandle>> { return { status: FileStatus.Ok, value: this.handle }; }
  async read(): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> { return { status: FileStatus.Ok, value: { bytes: this.bytes, eof: true } }; }
  async appendFull(_handle: FileHandle, input: { expected_offset: number; bytes: Uint8Array }): Promise<FileResult<{ start_offset: number; end_offset: number }>> {
    this.calls.push("append");
    if (this.throwAppend) throw new Error("port failure");
    if (this.appendFault) return { status: FileStatus.Fault, error: this.appendFault };
    const start_offset = this.bytes.length;
    this.bytes = Buffer.concat([this.bytes, input.bytes]);
    return { status: FileStatus.Ok, value: { start_offset, end_offset: this.bytes.length + this.offsetDelta } };
  }
  async sync(): Promise<FileResult<void>> {
    this.calls.push("sync");
    if (this.waitForSync) await this.waitForSync;
    if (this.throwSync) throw new Error("sync failure");
    return this.syncFault ? { status: FileStatus.Fault, error: this.syncFault } : { status: FileStatus.Ok, value: undefined };
  }
  async close(): Promise<FileResult<void>> { return { status: FileStatus.Ok, value: undefined }; }
  async publishPrepared(): Promise<PublicationResult> { return { status: PublicationStatus.Published, error: null }; }
}
function writer(files: TestFiles, options: { max_pending?: number; last_durable_boundary?: DurableReceipt; initial_offset?: number } = {}): AuthoritativeJournalStore {
  return new AuthoritativeJournalStore({
    files, handle: files.handle, codec: codec(), service_instance_id: id, segment_id: secondId,
    initial_offset: options.initial_offset ?? 0, last_durable_boundary: options.last_durable_boundary ?? null,
    storage_epoch: 3, event_id: () => id, recorded_at: () => time, ...options,
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => { throw new Error("Deferred not initialized."); };
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

describe("RFC 8785 canonical JSON", () => {
  it("matches the RFC serialization sample without normalizing strings", () => {
    const value: unknown = JSON.parse('{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],"string":"€$\\u000f\\nA\'B\\\"\\\\\\\\\\\"/","literals":[null,true,false]}');
    expect(canonicalJson(value)).toBe('{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\\"\\\\\\\\\\\"/"}');
    expect(canonicalJson({ value: "é" })).not.toBe(canonicalJson({ value: "e\u0301" }));
  });

  it("sorts property names by UTF-16 code units and preserves array order", () => {
    expect(canonicalJson({ "דּ": 7, "😀": 6, "€": 5, "ö": 4, "\u0080": 3, "1": 2, "\r": 1 }))
      .toBe('{"\\r":1,"1":2,"\u0080":3,"ö":4,"€":5,"😀":6,"דּ":7}');
    expect(canonicalJson([-0, 1e-6, 1e-7, 1e20, 1e21])).toBe("[0,0.000001,1e-7,100000000000000000000,1e+21]");
  });

  it.each([NaN, Infinity, -Infinity, undefined, 1n, Symbol("x"), () => 1, "\ud800", "\udfff", { "\ud800": 1 }, new Date()])(
    "rejects non-JSON or invalid Unicode values: %s", (value) => {
      expect(() => canonicalJson(value)).toThrow();
    },
  );

  it("rejects cycles, sparse arrays, hidden properties and accessors", () => {
    const cycle: { self?: object } = {};
    cycle.self = cycle;
    const getter = Object.defineProperty({}, "x", { enumerable: true, get() { throw new Error("getter invoked"); } });
    expect(() => canonicalJson(cycle)).toThrow("Cyclic");
    expect(() => canonicalJson(Array(2))).toThrow("Sparse");
    expect(() => canonicalJson(Object.defineProperty({}, "x", { value: 1 }))).toThrow("Non-data");
    expect(() => canonicalJson(getter)).toThrow("Non-data");
    expect(() => canonicalJson({ [Symbol("x")]: 1 })).toThrow("Symbol");
  });

  it("preserves container, descriptor and scalar failure priority", () => {
    const limits = { max_bytes: 1, max_depth: 1 };
    expect(() => canonicalJson(Array(2), limits)).toThrow("Sparse or extended JSON array.");
    const hidden = Object.defineProperty({}, "\ud800", { value: NaN });
    expect(() => canonicalJson(hidden, limits)).toThrow("Non-data JSON property.");
    expect(() => canonicalJson({ x: NaN }, limits)).toThrow("JSON byte limit exceeded.");
    expect(() => canonicalJson([[undefined]], { max_bytes: 100, max_depth: 1 })).toThrow("JSON depth limit exceeded.");
  });

  it("bounds UTF-8 bytes and depth, while allowing shared non-cyclic values", () => {
    expect(() => canonicalJson("€", { max_bytes: 4, max_depth: 2 })).toThrow("byte limit");
    expect(() => canonicalJson({ a: { b: 1 } }, { max_bytes: 100, max_depth: 1 })).toThrow("depth limit");
    expect(() => canonicalJson({}, { max_bytes: 0, max_depth: 1 })).toThrow("positive safe");
    const shared = { x: 1 };
    expect(canonicalJson([shared, shared])).toBe('[{"x":1},{"x":1}]');
  });
});

describe("journal encoding and chain verification", () => {
  it.each(["\n", "\r", "\r\n", "\u2028", "\u2029", "\n\n"])("rejects boundary hashes with trailing line separators %#", (suffix) => {
    const boundary = { record_seq: 1, record_hash: `${"a".repeat(64)}${suffix}` };
    expect(() => validateBoundary(boundary)).toThrow("Invalid journal boundary");
    expect(() => codec().verifyLine(codec().encode(draft(), metadata).bytes, boundary)).toThrow("Invalid journal boundary");
    const files = new TestFiles();
    expect(() => writer(files, {
      last_durable_boundary: { ...boundary, event_id: id, segment_id: id, storage_epoch: 1 },
    })).toThrow("Invalid journal boundary");
    expect(files.calls).toEqual([]);
  });

  it.each(["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), `${"a".repeat(63)}\n`])(
    "requires exactly 64 lowercase hexadecimal boundary characters %#", (record_hash) => {
      expect(() => validateBoundary({ record_seq: 1, record_hash })).toThrow("Invalid journal boundary");
    },
  );

  it("accepts valid genesis and non-genesis SHA-256 boundaries", () => {
    expect(() => validateBoundary(genesis)).not.toThrow();
    expect(() => validateBoundary({ record_seq: 1, record_hash: "0123456789abcdef".repeat(4) })).not.toThrow();
  });

  it("hashes all unsigned fields and emits exactly one LF", () => {
    const encoded = codec().encode(draft(), metadata);
    const expected = createHash("sha256").update(canonicalJson({ schema_version: 1, ...draft(), ...metadata })).digest("hex");
    expect(encoded.record.record_hash).toBe(expected);
    expect(encoded.bytes.at(-1)).toBe(10);
    expect(Buffer.from(encoded.bytes).toString("utf8").split("\n")).toHaveLength(2);
    expect(codec().verifyLine(encoded.bytes, genesis)).toEqual(encoded.record);
    const reordered = Buffer.from(`${JSON.stringify(encoded.record, null, 0)}\n`);
    expect(codec().verifyLine(reordered, genesis)).toEqual(encoded.record);
  });

  it("rejects missing validators, unknown fields, malformed metadata and oversized records", () => {
    expect(() => createFixtureJournalCodec(new Map()).encode(draft(), metadata)).toThrow("No closed validator");
    expect(() => codec().encode({ ...draft(), unexpected: true }, metadata)).toThrow("only event_type");
    expect(() => codec().encode({ ...draft(), payload: { ...draft().payload, unknown: true } }, metadata)).toThrow("Invalid journal");
    expect(() => codec().encode({ ...draft(), correlation: { token: "secret" } }, metadata)).toThrow("Invalid journal");
    expect(() => codec().encode(draft(), { ...metadata, record_seq: 0 })).toThrow("Invalid journal");
    expect(() => codec().encode(draft(), { ...metadata, event_id: "bad" })).toThrow("Invalid journal");
    const limited = createFixtureJournalCodec(new Map([[JournalEventType.ProtocolRegistered, validateRegistered]]), { max_bytes: 700, max_depth: 64 });
    expect(() => limited.encode(draft(), metadata)).toThrow("byte limit");
  });

  it("requires sequence continuity and retains recorded hashes when reading", () => {
    const first = codec().encode(draft(), metadata);
    const second = codec().encode(draft(), { ...metadata, record_seq: 2, prev_record_hash: first.record.record_hash });
    expect(codec().verifyLine(second.bytes, first.record)).toEqual(second.record);
    expect(() => codec().verifyLine(second.bytes, genesis)).toThrow("sequence");
    expect(codec().verifyLine(second.bytes, { record_seq: 1, record_hash: "f".repeat(64) })).toEqual(second.record);
    const tampered = Buffer.from(`${JSON.stringify({ ...first.record, recorded_at: "2026-01-02T00:00:00Z" })}\n`);
    expect(codec().verifyLine(tampered, genesis)).toMatchObject({ recorded_at: "2026-01-02T00:00:00Z", record_hash: first.record.record_hash });
    expect(codec().verifyLine(first.bytes, { record_seq: 0, record_hash: "f".repeat(64) })).toEqual(first.record);
  });

  it("rejects incomplete tails, duplicate keys, invalid UTF-8, multiple lines and unknown events", () => {
    const encoded = codec().encode(draft(), metadata);
    const text = Buffer.from(encoded.bytes).toString("utf8");
    expect(() => codec().verifyLine(encoded.bytes.subarray(0, -1), genesis)).toThrow("lacks LF");
    expect(() => codec().verifyLine(Buffer.from(text.replace('"record_seq":1', '"record_seq":0,"record_seq":1')), genesis)).toThrow("Duplicate");
    expect(() => codec().verifyLine(Buffer.from(text.replace('"fact_key":', '"fact_key":"ignored","fact_key":')), genesis)).toThrow("Duplicate");
    expect(() => codec().verifyLine(Buffer.from([0xff, 10]), genesis)).toThrow();
    expect(() => codec().verifyLine(Buffer.from(`\ufeff${text}`), genesis)).toThrow();
    expect(() => codec().verifyLine(Buffer.concat([encoded.bytes, encoded.bytes]), genesis)).toThrow("one complete");
    expect(() => codec().verifyLine(Buffer.from(text.replace("protocol_registered", "future_event")), genesis)).toThrow("No closed validator");
  });
});

describe("serialized durable journal writer", () => {
  it("serializes concurrent appends and syncs before returning continuous receipts", async () => {
    const files = new TestFiles();
    const journal = writer(files);
    const results = await Promise.all([journal.recordFact(draft()), journal.recordFact(draft()), journal.recordFact(draft())]);
    expect(files.calls).toEqual(["append", "sync", "append", "sync", "append", "sync"]);
    expect(results.map((result) => result.status === WriteStatus.Durable ? result.receipt.record_seq : null)).toEqual([1, 2, 3]);
    let boundary = genesis;
    for (const text of files.bytes.toString("utf8").trimEnd().split("\n")) {
      const record = codec().verifyLine(Buffer.from(`${text}\n`), boundary);
      boundary = record;
    }
    expect(journal.status().last_durable_boundary?.record_hash).toBe(boundary.record_hash);
    expect(journal.status().storage_epoch).toBe(3);
  });

  it("does not return a durable receipt while sync is pending and snapshots queued inputs", async () => {
    const files = new TestFiles();
    const gate = deferred();
    files.waitForSync = gate.promise;
    const journal = writer(files);
    const mutable = draft();
    const pending = journal.recordFact(mutable);
    mutable.payload.fact_key = "changed-after-submit";
    await Promise.resolve();
    expect(files.calls).toEqual(["append"]);
    await Promise.resolve();
    expect(files.calls).toEqual(["append", "sync"]);
    expect(journal.status().last_durable_boundary).toBeNull();
    gate.resolve();
    expect((await pending).status).toBe("durable");
    expect(codec().verifyLine(files.bytes, genesis).payload).toMatchObject({ fact_key: `${id}/registered` });
  });

  it("rejects invalid input without writing, consuming a sequence or poisoning later writes", async () => {
    const files = new TestFiles();
    const journal = writer(files);
    const invalid = { ...draft(), payload: { ...draft().payload, unexpected: true } };
    expect((await journal.recordFact(invalid)).status).toBe("rejected");
    expect(files.calls).toEqual([]);
    const valid = await journal.recordFact(draft());
    expect(valid.status === WriteStatus.Durable && valid.receipt.record_seq).toBe(1);
    expect(journal.status().storage_epoch).toBe(3);
  });

  it.each([WriteOutcome.NotStarted, WriteOutcome.Uncertain] as const)("freezes queued writes after append %s", async (outcome) => {
    const files = new TestFiles();
    files.appendFault = fault(outcome);
    const journal = writer(files);
    const results = await Promise.all([journal.recordFact(draft()), journal.recordFact(draft())]);
    expect(results[0]).toMatchObject({ status: "storage_fault", phase: "append", write_outcome: outcome, storage_epoch: 4 });
    expect(results[1]).toEqual(results[0]);
    files.appendFault = null;
    expect(await journal.recordFact(draft())).toEqual(results[0]);
    expect(files.calls).toEqual(["append"]);
  });

  it("treats sync failure as uncertain even if the sync call reports not_started", async () => {
    const files = new TestFiles();
    const journal = writer(files);
    const first = await journal.recordFact(draft());
    files.syncFault = fault(WriteOutcome.NotStarted);
    const failed = await journal.recordFact(draft());
    expect(failed).toMatchObject({ status: "storage_fault", phase: "sync", write_outcome: "uncertain", storage_epoch: 4 });
    expect(journal.status().last_durable_boundary).toEqual(first.status === WriteStatus.Durable ? first.receipt : null);
    expect(files.bytes.toString("utf8").trimEnd().split("\n")).toHaveLength(2);
    expect((await journal.recordFact(draft())).status).toBe("storage_fault");
    expect(files.calls).toEqual(["append", "sync", "append", "sync"]);
  });

  it("freezes the gate if the file adapter reports inconsistent offsets", async () => {
    const files = new TestFiles();
    files.offsetDelta = -1;
    const journal = writer(files);
    expect(await journal.recordFact(draft())).toMatchObject({ status: "storage_fault", code: "offset_mismatch", write_outcome: "uncertain" });
    expect(files.calls).toEqual(["append"]);
  });

  it.each(["append", "sync"])("converts thrown %s errors to uncertain storage faults", async (phase) => {
    const files = new TestFiles();
    files.throwAppend = phase === "append";
    files.throwSync = phase === "sync";
    expect(await writer(files).recordFact(draft())).toMatchObject({ status: "storage_fault", phase, code: "file_port_threw", write_outcome: "uncertain" });
  });

  it("bounds pending submissions without appending rejected descriptions later", async () => {
    const files = new TestFiles();
    const gate = deferred();
    files.waitForSync = gate.promise;
    const journal = writer(files, { max_pending: 1 });
    const first = journal.recordFact(draft());
    expect((await journal.recordFact(draft())).status).toBe("rejected");
    gate.resolve();
    expect((await first).status).toBe("durable");
    expect(files.calls).toEqual(["append", "sync"]);
  });

  it("continues a verified boundary across segments and rejects exhausted sequences", async () => {
    const files = new TestFiles();
    const boundary: DurableReceipt = { event_id: id, record_seq: 41, record_hash: "a".repeat(64), segment_id: id, storage_epoch: 1 };
    const result = await writer(files, { last_durable_boundary: boundary }).recordFact(draft());
    expect(result.status === WriteStatus.Durable && result.receipt.record_seq).toBe(42);
    expect(codec().verifyLine(files.bytes, boundary).segment_id).toBe(secondId);
    const exhausted = new TestFiles();
    expect(await writer(exhausted, { last_durable_boundary: { ...boundary, record_seq: Number.MAX_SAFE_INTEGER } }).recordFact(draft()))
      .toMatchObject({ status: "storage_fault", code: "record_seq_exhausted", write_outcome: "not_started" });
    expect(exhausted.calls).toEqual([]);
  });
});
