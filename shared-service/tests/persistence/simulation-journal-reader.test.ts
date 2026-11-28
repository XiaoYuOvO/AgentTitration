import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, TransportPhase, WriteOutcome } from "../../../contracts/src/journal.js";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault } from "../../src/ports/platform.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { JournalSegmentKind } from "../../src/infrastructure/persistence/journal-segment-types.js";
import type { JournalReadPort, JournalSegmentReference } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { SimulationJournalReader } from "../../src/infrastructure/persistence/simulation-journal-reader.js";
import { fixtureId } from "../fixtures/action-context.js";

const segment1 = fixtureId(901), segment2 = fixtureId(902), instance = fixtureId(903);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fault: PlatformFault = { operation: "read", phase: "read", code: "injected", platform_code: null, message: "Injected file fault.", write_outcome: WriteOutcome.NotStarted };
function log() {
  const codec = createSimulationJournalCodec();
  const draft = { event_type: JournalEventType.DeviceObservation as const, correlation: {}, payload: {
    fact_key: "传输/样品🙂", operation_id: fixtureId(910), originating_service_instance_id: instance,
    originating_communication_generation: fixtureId(911), observed_communication_generation: fixtureId(911), pico_request_id: 1,
    observed_at: "2026-01-01T00:00:00Z", evidence_id: fixtureId(912),
    observation: { kind: ObservationKind.Transport, phase: TransportPhase.WriteCompleted, code: "跨块中文🙂" } } };
  const first = codec.encode(draft, { record_seq: 1, event_id: fixtureId(920), recorded_at: "2026-01-01T00:00:00Z",
    service_instance_id: instance, segment_id: segment1, prev_record_hash: GENESIS_HASH });
  const second = codec.encode(draft, { record_seq: 2, event_id: fixtureId(921), recorded_at: "2026-01-01T00:00:01Z",
    service_instance_id: instance, segment_id: segment2, prev_record_hash: first.record.record_hash });
  const closed: JournalSegmentReference = { kind: JournalSegmentKind.Closed, path: "one.jsonl", segment_id: segment1,
    first_record_seq: 1, prev_record_hash: GENESIS_HASH, byte_length: first.bytes.byteLength, sha256: hash(first.bytes),
    last_record_seq: 1, last_record_hash: first.record.record_hash };
  const active: JournalSegmentReference = { kind: JournalSegmentKind.Active, path: "two.jsonl", segment_id: segment2,
    first_record_seq: 2, prev_record_hash: first.record.record_hash };
  return { first, second, closed, active };
}
class Files implements JournalReadPort {
  readonly handles = new Map<symbol, Buffer>();
  opened = 0; closed = 0; reads = 0; chunkCap = 19;
  readFault: PlatformFault | null = null;
  closeFault: PlatformFault | null = null;
  noProgress = false;
  beforeRead: (() => Promise<void>) | null = null;
  constructor(readonly data: Record<string, Uint8Array>) {}
  async open(path: string): Promise<FileResult<FileHandle>> {
    this.opened += 1;
    const bytes = this.data[path];
    if (!bytes) return { status: FileStatus.Fault, error: fault };
    const handle = { id: Symbol(path) };
    this.handles.set(handle.id, Buffer.from(bytes));
    return { status: FileStatus.Ok, value: handle };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    this.reads += 1;
    if (this.beforeRead) await this.beforeRead();
    if (this.readFault) return { status: FileStatus.Fault, error: this.readFault };
    if (this.noProgress) return { status: FileStatus.Ok, value: { bytes: new Uint8Array(), eof: false } };
    const data = this.handles.get(handle.id);
    if (!data) throw new Error("Unknown test handle.");
    const bytes = data.subarray(input.offset, input.offset + Math.min(input.max_bytes, this.chunkCap));
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= data.length } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    this.closed += 1;
    if (this.closeFault) return { status: FileStatus.Fault, error: this.closeFault };
    this.handles.delete(handle.id);
    return { status: FileStatus.Ok, value: undefined };
  }
}
describe("有界模拟日志段读取", () => {
  it("按字节跨块恢复中文和连续两段，核对封闭段哈希并关闭文件", async () => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes, "two.jsonl": source.second.bytes });
    files.chunkCap = 1;
    const reader = new SimulationJournalReader(files, 2, { read_chunk_bytes: 7, max_line_bytes: 2048 });
    expect(await reader.readSegment(source.closed)).toMatchObject({ status: "complete", summary: {
      file_sha256: hash(source.first.bytes), valid_prefix_bytes: source.first.bytes.byteLength, tail: null,
      last_verified_boundary: { record_seq: 1, storage_epoch: 2 } } });
    expect(await reader.readSegment(source.active)).toMatchObject({ status: "complete", summary: { last_verified_boundary: { record_seq: 2 } } });
    expect(files.closed).toBe(2);
    expect(files.handles.size).toBe(0);
    expect(reader.status()).toMatchObject({ stopped: false, active_segment_read: true });
    expect(await reader.readSegment(source.active)).toMatchObject({ status: "rejected", error: { code: "stopped" } });
    expect(files.opened).toBe(2);
  });
  it("活动段只报告最后无LF片段，JSON可解析也不重放", async () => {
    const source = log(), tail = Buffer.from('{"尾部":"🙂"}'), bytes = Buffer.concat([source.first.bytes, tail]);
    const files = new Files({ "one.jsonl": bytes }), reader = new SimulationJournalReader(files, 2);
    const reference: JournalSegmentReference = { kind: JournalSegmentKind.Active, path: "one.jsonl", segment_id: segment1, first_record_seq: 1, prev_record_hash: GENESIS_HASH };
    expect(await reader.readSegment(reference)).toMatchObject({ status: "incomplete_tail", summary: {
      observed_bytes: bytes.length, valid_prefix_bytes: source.first.bytes.byteLength, file_sha256: hash(bytes),
      tail: { offset: source.first.bytes.byteLength, byte_length: tail.length, sha256: hash(tail) }, last_verified_boundary: { record_seq: 1 } } });
    expect(files.data["one.jsonl"]).toEqual(bytes);
    expect(files.closed).toBe(1);
  });
  it("封闭段拒绝尾片段，不能继续下一段", async () => {
    const source = log(), bytes = Buffer.concat([source.first.bytes, Buffer.from("{tail")]);
    const files = new Files({ "one.jsonl": bytes, "two.jsonl": source.second.bytes }), reader = new SimulationJournalReader(files, 2);
    expect(await reader.readSegment({ ...source.closed, byte_length: bytes.length, sha256: hash(bytes) })).toMatchObject({ status: "rejected", error: { code: "closed_tail" } });
    expect(await reader.readSegment(source.active)).toMatchObject({ status: "rejected", error: { code: "closed_tail" } });
    expect(files.opened).toBe(1);
  });
  it.each(["length", "hash", "end"])("封闭段%s引用错误保持只读拒绝", async field => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes });
    const reference = { ...source.closed, ...(field === "length" ? { byte_length: source.first.bytes.byteLength + 1 }
      : field === "hash" ? { sha256: "f".repeat(64) } : { last_record_seq: 2 }) };
    const result = await new SimulationJournalReader(files, 2).readSegment(reference);
    expect(result.status).toBe(field === "hash" ? "complete" : "rejected");
    expect(result.error?.code).toBe(field === "length" ? "length_mismatch" : field === "end" ? "boundary_mismatch" : undefined);
    expect(files.closed).toBe(1);
  });
  it("读取和关闭同时失败时保留两项故障，不报告完整文件哈希", async () => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes });
    files.readFault = fault; files.closeFault = { ...fault, operation: "close", code: "close_failed" };
    const reader = new SimulationJournalReader(files, 2), result = await reader.readSegment(source.closed);
    expect(result).toMatchObject({ status: "rejected", summary: { file_sha256: null, valid_prefix_bytes: 0 }, error: {
      code: "read_failed", platform_fault: fault, close_fault: files.closeFault } });
    expect(reader.status().stopped).toBe(true);
    expect(files.closed).toBe(1);
  });
  it("零进展和超长行立即停止并关闭，避免无界循环或缓冲", async () => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes });
    files.noProgress = true;
    expect(await new SimulationJournalReader(files, 2).readSegment(source.closed)).toMatchObject({ status: "rejected", error: { code: "no_progress" } });
    expect(files.reads).toBe(1);
    files.noProgress = false;
    expect(await new SimulationJournalReader(files, 2, { read_chunk_bytes: 16, max_line_bytes: 32 }).readSegment(source.closed))
      .toMatchObject({ status: "rejected", error: { code: "line_limit" } });
    expect(files.closed).toBe(2);
  });
  it("封闭段不得声明空序号范围，读取前即拒绝", async () => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes, "empty.jsonl": new Uint8Array() });
    const reader = new SimulationJournalReader(files, 2);
    expect((await reader.readSegment(source.closed)).status).toBe("complete");
    expect(await reader.readSegment({ ...source.closed, path: "empty.jsonl", segment_id: segment2, first_record_seq: 2,
      prev_record_hash: source.first.record.record_hash, byte_length: 0, sha256: hash(new Uint8Array()) }))
      .toMatchObject({ status: "rejected", error: { code: "invalid_reference" } });
    expect(files.opened).toBe(1);
  });
  it("并发读取返回busy，不影响原有读取", async () => {
    const source = log(), files = new Files({ "one.jsonl": source.first.bytes });
    let release = () => {};
    const ready = new Promise<void>(resolve => { release = resolve; });
    files.beforeRead = () => ready;
    const reader = new SimulationJournalReader(files, 2), pending = reader.readSegment(source.closed);
    expect(await reader.readSegment(source.closed)).toMatchObject({ status: "rejected", error: { code: "busy" } });
    release();
    expect((await pending).status).toBe("complete");
    expect(reader.status().stopped).toBe(false);
  });
});
