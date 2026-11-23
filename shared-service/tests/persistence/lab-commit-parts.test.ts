import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { LabCommitDraft } from "../../../contracts/src/lab-data-commit.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

function scenario() {
  const files = new MemoryJournalFiles(), segment_id = randomUUID(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, segment_id, service_instance_id: randomUUID(), codec,
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1 });
  return { files, writer, segment_id, codec, replay: new SimulationJournalReplay(1) };
}
function draft(count: number): LabCommitDraft {
  return { event_type: JournalEventType.LabDataCommitted, correlation: { request_id: randomUUID(), purpose: ClientPurpose.Management },
    payload: { base_hash: "1".repeat(64), reason: "批量导入", authorization_source: "现场操作员",
      changes: Array.from({ length: count }, () => {
        const id = randomUUID();
        return { section: LabDataSchemaName.Drugs, id, expected_version: 0,
          record: { drug_id: id, version: 1, name: "试剂", cas_number: null, description: "水".repeat(4000) } };
      }) } };
}
function lines(files: MemoryJournalFiles) {
  return files.bytes.toString("utf8").trimEnd().split("\n").map(text => Buffer.from(text + "\n"));
}

describe("大批量现场日志提交", () => {
  it("最后一片写完时数据仍不可见，封口后完整发布并可重放", async () => {
    const { writer, files, segment_id, replay, codec } = scenario(), group = draft(100);
    expect((await writer.recordLabChanges(group, () => true)).status).toBe(WriteStatus.Durable);
    const records = lines(files), seal = records.pop()!;
    expect(records.length).toBeGreaterThan(1);
    for (const part of records) {
      expect(part.byteLength).toBeLessThan(1048576);
      replay.consumeLine(part, segment_id);
    }
    expect(replay.readLabCatalog().checkpoint()).toEqual([]);
    const checkpoint = writer.readLabCatalog().checkpoint();
    expect(checkpoint).toHaveLength(100);
    const broken = new SimulationJournalReplay(1);
    for (const part of records) broken.consumeLine(part, segment_id);
    const { payload, correlation, event_type, ...metadata } = JSON.parse(seal.toString("utf8"));
    const corrupt = codec.encode({ payload: { ...payload, sha256: "0".repeat(64) }, correlation, event_type }, metadata);
    expect(() => broken.consumeLine(corrupt.bytes, segment_id)).toThrow();
    expect(broken.readLabCatalog().checkpoint()).toEqual([]);
    replay.consumeLine(seal, segment_id);
    expect(replay.readLabCatalog().checkpoint()).toEqual(checkpoint);
  });
  it("授权在分片刷盘后失效时保留旧目录，随后可提交并恢复新的修改", async () => {
    const { writer, files, replay, segment_id } = scenario();
    const group = draft(100);
    expect((await writer.recordLabChanges(group, () => !files.bytes.length)).status).toBe(WriteStatus.Rejected);
    expect(lines(files)).toHaveLength(1);
    expect(writer.readLabCatalog().checkpoint()).toEqual([]);
    const small = draft(1);
    expect((await writer.recordLabChanges(small, () => true)).status).toBe(WriteStatus.Durable);
    const records = lines(files);
    expect(records).toHaveLength(2);
    for (const line of records) replay.consumeLine(line, segment_id);
    expect(replay.readLabCatalog().checkpoint().map(row => row.change.id)).toEqual([small.payload.changes[0]!.id]);
  });
});
