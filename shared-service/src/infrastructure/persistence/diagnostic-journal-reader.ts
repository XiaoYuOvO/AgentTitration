import { Type } from "@sinclair/typebox";
import { createValidator } from "../../../../contracts/src/validation.js";
import { JournalEventType, JournalEventTypes, RegisteredRecordSchema } from "../../../../contracts/src/journal-schema.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import { GENESIS_HASH, JournalCodec, type RecordData } from "./journal-codec.js";
import { JournalSegmentKind, JournalSegmentStatus, type JournalReadPort } from "./journal-segment-types.js";
import { JournalSegmentReader } from "./simulation-journal-reader.js";
import { readPublicationChain } from "./read-publication-chain.js";
import { readRetentionBaseline } from "./retention-baseline.js";
import { readPublicationFile } from "./read-publication-file.js";
import { verifyEmptyBaseline } from "./publication-validation.js";

const validateEnvelope = createValidator(Type.Object({ ...RegisteredRecordSchema.properties,
  event_type: Type.Enum(JournalEventType), payload: Type.Record(Type.String(), Type.Unknown()) }, { additionalProperties: false }));
const codec = new JournalCodec(new Map(JournalEventTypes.map(event_type => [event_type, { event_type, validate: validateEnvelope }])));
export async function readDiagnosticJournal(files: JournalReadPort, accept: (record: RecordData) => void) {
  const chain = await readPublicationChain(files);
  if (!chain.ok) throw new Error(`日志发布链验证失败 ${chain.error.path} · ${chain.error.code}。`);
  const { generation } = chain.publication, baseline = generation.baseline;
  let receipt: DurableReceipt | null = null;
  if (baseline.through_record_seq === 0) verifyEmptyBaseline(await readPublicationFile(files, baseline.path), generation);
  else receipt = (await readRetentionBaseline(files, baseline, 1)).state.boundary;
  const reader = new JournalSegmentReader(files, { status: () => ({ last_verified_boundary: receipt }), consumeLine(line, segment_id) {
    const r = codec.verifyLine(line, receipt ?? { record_seq: 0, record_hash: GENESIS_HASH });
    if (r.segment_id !== segment_id) throw new Error("日志记录与发布段身份不一致。");
    accept(r);
    receipt = { record_seq: r.record_seq, record_hash: r.record_hash, segment_id, event_id: r.event_id, storage_epoch: 1 };
    return receipt;
  } });
  const references = [...generation.closed_segments.map(r => ({ kind: JournalSegmentKind.Closed as const, path: r.path,
    first_record_seq: r.first_record_seq, prev_record_hash: r.prev_record_hash, last_record_seq: r.last_record_seq,
    last_record_hash: r.last_record_hash, segment_id: r.segment_id, sha256: r.sha256, byte_length: r.byte_length })),
    { kind: JournalSegmentKind.Active as const, ...generation.active_segment }];
  let incomplete_tail = false;
  for (const r of references) {
    const result = await reader.readSegment(r);
    if (result.status === JournalSegmentStatus.Rejected)
      throw new Error(`日志段验证失败 ${r.path} · ${result.error.phase}/${result.error.code}，上次已验证序号 ${reader.status().last_verified_boundary?.record_seq ?? baseline.through_record_seq}。请核对该发布段及其归档副本。`);
    incomplete_tail = result.status === JournalSegmentStatus.IncompleteTail;
  }
  const ending = reader.status().last_verified_boundary;
  return { through_record_seq: ending?.record_seq ?? baseline.through_record_seq, through_record_hash: ending?.record_hash ?? baseline.through_record_hash,
    first_available_seq: baseline.through_record_seq + 1, incomplete_tail };
}
