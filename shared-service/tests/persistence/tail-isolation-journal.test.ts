import { describe, expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import type { DurableReceipt, FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import type { TailQuarantineEvidence } from "../../../contracts/src/tail-quarantine.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { TailQuarantineJournalState } from "../../src/infrastructure/persistence/tail-isolation-journal.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { fileHash } from "../fixtures/journal-publication.js";
import { recoveryCommitFixture } from "../fixtures/recovery-commit.js";

const segment = fixtureId(1101), target = fixtureId(1102), evidenceId = fixtureId(1103);
function reference(bytes: Buffer, boundary: DurableReceipt): TailQuarantineEvidence {
  const tail = Buffer.from('{"partial":');
  return { evidence_id: evidenceId, segment_id: segment, source_byte_length: bytes.length + tail.length,
    source_sha256: fileHash(Buffer.concat([bytes, tail])), first_record_seq: 1, prev_record_hash: GENESIS_HASH,
    valid_prefix_bytes: bytes.length, last_record_seq: boundary.record_seq, last_record_hash: boundary.record_hash,
    tail_byte_length: tail.length, tail_sha256: fileHash(tail) };
}
function recoveredWriter(source: SimulationJournalReplay, files: MemoryJournalFiles, storage_epoch = 2, segment_id = target) {
  return new AuthoritativeJournalStore({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    service_instance_id: fixtureId(1104), segment_id, initial_offset: 0, storage_epoch, enable_simulation_commits: true,
    last_durable_boundary: source.status().last_verified_boundary, recovery_source: source.finalizeForRecovery(),
    event_id: () => fixtureId(1105), recorded_at: () => "2026-01-01T00:00:00Z" });
}
async function scenario() {
  const base = createActionContext(), oldFiles = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const original = new AuthoritativeJournalStore({ files: oldFiles, handle: oldFiles.handle, codec, service_instance_id: fixtureId(1100),
    segment_id: segment, initial_offset: 0, storage_epoch: 1, last_durable_boundary: null, enable_simulation_commits: true });
  expect((await original.commit({ event_type: JournalEventType.SimulationInitialized, commit_id: fixtureId(1110),
    correlation: { operation_id: fixtureId(1111) }, input_event_ids: [], settlement_keys: [],
    payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: fixtureId(205), snapshot: base.task.value.snapshot },
    changes: [{ entity_kind: EntityKind.Device, entity_id: base.device.entity_id, expected_version: 0, replacement: base.device },
      ...base.inventories.map(entry => ({ entity_kind: EntityKind.Inventory as const, entity_id: entry.entity_id, expected_version: 0, replacement: entry }))],
  })).status).toBe("durable");
  const boundary = original.status().last_durable_boundary;
  if (!boundary) throw new Error("Missing initialization boundary.");
  const evidence = reference(oldFiles.bytes, boundary), source = new SimulationJournalReplay(2);
  source.configureTailQuarantineEvidence([evidence]); source.consumeLine(oldFiles.bytes, segment);
  const files = new MemoryJournalFiles(), writer = recoveredWriter(source, files);
  function recovery(current = writer) {
    const device = current.readDevice(base.device.entity_id), previous = current.status().last_durable_boundary;
    if (!device || !previous) throw new Error("Missing recovery state.");
    const inventories = base.inventories.map(entry => current.readInventory(entry.entity_id)!);
    return recoveryCommitFixture({ recovery_event_id: fixtureId(1112), now_ms: 3000, device, tasks: [], inventories },
      previous, fixtureId(1113), fixtureId(1114)).draft;
  }
  return { base, oldFiles, original, source, files, writer,
    boundary: writer.status().last_durable_boundary!, evidence, codec, recovery };
}
function gate() { let open!: () => void; const promise = new Promise<void>(resolve => { open = resolve; }); return { promise, open }; }

describe("tail isolation maintenance journal", () => {
  it("publishes only after sync and coalesces concurrent retries without changing entities", async () => {
    const s = await scenario(), entered = gate(), release = gate(), before = s.writer.readDevice(s.base.device.entity_id);
    s.files.beforeSync = async () => { entered.open(); await release.promise; };
    const first = s.writer.recordTailQuarantine(evidenceId), retry = s.writer.recordTailQuarantine(evidenceId);
    await entered.promise;
    try {
      expect(s.writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 1, last_durable_boundary: s.boundary });
      expect(s.writer.readDevice(s.base.device.entity_id)).toEqual(before);
    } finally { release.open(); }
    const result = await first;
    expect(result).toMatchObject({ status: "durable", receipt: { record_seq: 2, segment_id: target } });
    expect(await retry).toEqual(result);
    expect(s.files.calls).toEqual(["append", "sync"]);
    expect(s.writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 0 });
    expect(s.writer.readDevice(s.base.device.entity_id)).toEqual(before);
    expect(s.source.readDevice(s.base.device.entity_id)).toEqual(before);
  });
  it("requires isolation before recovery and binds the recovery to the new predecessor", async () => {
    const s = await scenario(), stale = s.recovery();
    expect(await s.writer.commit(stale)).toMatchObject({ status: "rejected", message: "Tail isolation records are required before recovery." });
    expect(s.files.calls).toEqual([]);
    const isolated = await s.writer.recordTailQuarantine(evidenceId);
    expect(await s.writer.commit(stale)).toMatchObject({ status: "rejected", message: "Recovery predecessor is no longer current." });
    expect((await s.writer.commit(s.recovery())).status).toBe("durable");
    expect(s.writer.status()).toMatchObject({ recovery_pending: false, pending_tail_isolations: 0, last_durable_boundary: { record_seq: 3 } });
    expect(await s.writer.recordTailQuarantine(evidenceId)).toEqual(isolated);
    expect(s.files.calls).toEqual(["append", "sync", "append", "sync"]);
  });
  it("rejects unknown evidence and keeps the ordinary fact port closed to maintenance", async () => {
    const s = await scenario(), prepared = new TailQuarantineJournalState([s.evidence]).prepare(evidenceId, s.boundary)!;
    expect((await s.writer.recordTailQuarantine(fixtureId(1199))).status).toBe("rejected");
    expect((await s.writer.recordFact(prepared.draft as unknown as FactDraft)).status).toBe("rejected");
    expect(s.files.calls).toEqual([]);
  });
  it("freezes after failed sync and recovers an uncertain complete line without appending it again", async () => {
    const s = await scenario(), before = s.writer.readDevice(s.base.device.entity_id);
    s.files.syncFault = { operation: "sync", phase: "sync", code: "injected", platform_code: null,
      message: "Injected sync failure.", write_outcome: WriteOutcome.Uncertain };
    const failed = await s.writer.recordTailQuarantine(evidenceId);
    expect(failed).toMatchObject({ status: "storage_fault", phase: "sync", write_outcome: "uncertain", last_durable_boundary: s.boundary });
    expect(s.writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 1, storage_epoch: 3 });
    expect(s.writer.readDevice(s.base.device.entity_id)).toEqual(before);
    expect(await s.writer.recordTailQuarantine(evidenceId)).toEqual(failed);
    const rebuilt = new SimulationJournalReplay(3);
    rebuilt.configureTailQuarantineEvidence([s.evidence]);
    rebuilt.consumeLine(s.oldFiles.bytes, segment); rebuilt.consumeLine(s.files.bytes, target);
    const nextFiles = new MemoryJournalFiles(), writer = recoveredWriter(rebuilt, nextFiles, 3, fixtureId(1120));
    expect(await writer.recordTailQuarantine(evidenceId)).toMatchObject({ status: "durable", receipt: { event_id: fixtureId(1105), record_seq: 2, storage_epoch: 3 } });
    expect(writer.status()).toMatchObject({ recovery_pending: true, pending_tail_isolations: 0 });
    expect(nextFiles.calls).toEqual([]);
  });
  it.each([false, true])("rejects undeclared or changed replay evidence (changed=%s)", async changed => {
    const s = await scenario(); await s.writer.recordTailQuarantine(evidenceId);
    const replay = new SimulationJournalReplay(3);
    replay.configureTailQuarantineEvidence(changed ? [{ ...s.evidence, segment_id: fixtureId(1199) }] : []);
    replay.consumeLine(s.oldFiles.bytes, segment);
    expect(() => replay.consumeLine(s.files.bytes, target)).toThrow("undeclared, changed or already recorded");
    expect(replay.status()).toMatchObject({ status: "rejected", error: { code: "invalid_maintenance" }, last_verified_boundary: { record_seq: 1 } });
    expect(replay.readDevice(s.base.device.entity_id)).toEqual(s.original.readDevice(s.base.device.entity_id));
  });
  it("rejects a second valid-chain isolation record for the same evidence", async () => {
    const s = await scenario(), saved = await s.writer.recordTailQuarantine(evidenceId);
    if (saved.status !== WriteStatus.Durable) throw new Error("Isolation did not complete.");
    const replay = new SimulationJournalReplay(3); replay.configureTailQuarantineEvidence([s.evidence]);
    replay.consumeLine(s.oldFiles.bytes, segment); replay.consumeLine(s.files.bytes, target);
    const draft = new TailQuarantineJournalState([s.evidence]).prepare(evidenceId, saved.receipt)!.draft;
    const repeated = s.codec.encode(draft, { record_seq: 3, prev_record_hash: saved.receipt.record_hash,
      event_id: fixtureId(1121), segment_id: target, service_instance_id: fixtureId(1104), recorded_at: "2026-01-01T00:00:01Z" });
    expect(() => replay.consumeLine(repeated.bytes, target)).toThrow("already recorded");
    expect(replay.status().last_verified_boundary?.record_seq).toBe(2);
  });
  it("snapshots the evidence context and transfers replayed receipts to the next writer", async () => {
    const s = await scenario(), saved = await s.writer.recordTailQuarantine(evidenceId);
    if (saved.status !== WriteStatus.Durable) throw new Error("Isolation did not complete.");
    const input = [{ ...s.evidence, tail_sha256: "f".repeat(64) }], replay = new SimulationJournalReplay(3);
    replay.configureTailQuarantineEvidence(input); input[0]!.segment_id = fixtureId(1199);
    expect(() => replay.configureTailQuarantineEvidence([])).toThrow("once before replay");
    replay.consumeLine(s.oldFiles.bytes, segment); replay.consumeLine(s.files.bytes, target);
    const files = new MemoryJournalFiles(), writer = recoveredWriter(replay, files, 3, fixtureId(1120));
    const result = await writer.recordTailQuarantine(evidenceId);
    expect(result).toMatchObject({ status: "durable", receipt: { ...saved.receipt, storage_epoch: 3 } });
    if (result.status === WriteStatus.Durable) expect(Object.isFrozen(result.receipt)).toBe(true);
    expect(files.calls).toEqual([]);
  });
  it("rejects recovery before a prior isolation record but allows recovery preceding a later tail", async () => {
    const s = await scenario(), draft = s.recovery(s.original);
    expect((await s.original.commit(draft)).status).toBe("durable");
    const lines = s.oldFiles.bytes.toString("utf8").split("\n").slice(0, -1).map(line => Buffer.from(`${line}\n`));
    const denied = new SimulationJournalReplay(3); denied.configureTailQuarantineEvidence([s.evidence]);
    denied.consumeLine(lines[0]!, segment);
    expect(() => denied.consumeLine(lines[1]!, segment)).toThrow("prior tail isolation record is missing");
    const allowed = new SimulationJournalReplay(3), boundary = s.original.status().last_durable_boundary!;
    allowed.configureTailQuarantineEvidence([reference(s.oldFiles.bytes, boundary)]);
    for (const line of lines) allowed.consumeLine(line, segment);
    expect(allowed.readDevice(s.base.device.entity_id)).toEqual(s.original.readDevice(s.base.device.entity_id));
  });
  it("validates the maintenance predecessor before encoding", async () => {
    const s = await scenario(), draft = new TailQuarantineJournalState([s.evidence]).prepare(evidenceId, s.boundary)!.draft;
    expect(() => s.codec.encode(draft, { record_seq: 3, prev_record_hash: s.boundary.record_hash,
      event_id: fixtureId(1121), service_instance_id: fixtureId(1104), segment_id: target, recorded_at: "2026-01-01T00:00:00Z" })).toThrow();
  });
});
