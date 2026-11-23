import { TextDecoder } from "node:util";
import { artifactCleanupTask } from "../artifact-cleanup-path.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { validateArchive } from "./retention-archive.js";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { PositiveInteger, Sha256, Uuid } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { FileStatus } from "../../ports/platform.js";
import type { FileResult } from "../../ports/platform.js";
import { BusinessCommitState } from "./business-commit-state.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { ArchivedRecord } from "./retention-archive.js";
import { BaselineLineKind, PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import type { PublicationGeneration } from "./publication-types.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import type { TailPublicationFiles } from "./tail-publication-types.js";
import { withPublicationFile } from "./read-publication-file.js";
import type { FileReference } from "./file-verification.js";
import type { SourceEvidence } from "./source-evidence-types.js";

type State = { business: ReturnType<BusinessCommitState["checkpoint"]>; boundary: DurableReceipt; archive: ArchivedRecord[]; segments: string[] };
export type RetentionBaseline = { state: State; cleanup: FileReference[]; evidence: { source: SourceEvidence; prefix_hash: string }[] };
type Row = { kind: BaselineLineKind; field: string; value: unknown; boundary?: unknown; schema_version?: number; count?: number; content_sha256?: string };
function parseRow(line: Buffer, decoder: TextDecoder): Row {
  try {
    const value = JSON.parse(decoder.decode(line));
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "kind")) invalid();
    return value;
  } catch { return invalid(); }
}
type Column = { field: string; values: unknown[]; scalar: boolean; set(value: unknown): void };
const validReceipt = createValidator(Type.Object({ event_id: Uuid, record_seq: PositiveInteger, record_hash: Sha256, segment_id: Uuid, storage_epoch: PositiveInteger }, { additionalProperties: false }));
const chunkSize = 65536, maxLineBytes = 32 * 1024 * 1024;
function invalid(): never { throw new PublicationReadFailure(PublicationReadCode.InvalidBaseline, "Invalid retention baseline."); }
function check<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}
function columns(input: RetentionBaseline): Map<string, Column> {
  const result = new Map<string, Column>();
  function add(obj: object, key: string, field: string) {
    const value: unknown = Reflect.get(obj, key), scalar = !Array.isArray(value);
    result.set(field, { field, values: Array.isArray(value) ? value : [value], scalar, set: entry => { Reflect.set(obj, key, entry); } });
  }
  for (const [key, value] of Object.entries(input.state.business)) {
    if (Array.isArray(value)) add(input.state.business, key, "business." + key);
    else for (const name of Object.keys(value)) add(value, name, "business." + key + "." + name);
  }
  for (const key of ["archive", "segments"] as const) add(input.state, key, key);
  for (const key of ["cleanup", "evidence"] as const) add(input, key, key);
  return result;
}
export async function saveRetentionBaseline(files: TailPublicationFiles, path: string, contents: RetentionBaseline): Promise<PublicationGeneration["baseline"]> {
  const handle = check(await files.createExclusive(path)), hash = createHash("sha256"), body = createHash("sha256");
  let offset = 0, count = 0, pending: Buffer[] = [], size = 0;
  async function flush() {
    if (!size) return;
    const data = Buffer.concat(pending);
    for (let index = 0; index < data.length; index += chunkSize) {
      const bytes = data.subarray(index, index + chunkSize);
      const written = check(await files.appendFull(handle, { expected_offset: offset, bytes }));
      if (written.start_offset !== offset || written.end_offset !== offset + bytes.length) invalid();
      offset += bytes.length;
    }
    pending = []; size = 0;
  }
  async function row(value: unknown, hashed = true) {
    const bytes = Buffer.from(JSON.stringify(value) + "\n");
    if (bytes.length > maxLineBytes) invalid();
    hash.update(bytes); if (hashed) body.update(bytes);
    pending.push(bytes); size += bytes.length; if (size >= chunkSize) await flush();
  }
  try {
    await row({ kind: BaselineLineKind.Header, schema_version: 1, boundary: contents.state.boundary });
    for (const column of columns(contents).values()) for (const value of column.values) {
      await row({ kind: BaselineLineKind.Data, field: column.field, value }); count++;
    }
    await row({ kind: BaselineLineKind.Footer, count, content_sha256: body.digest("hex") }, false);
    await flush(); check(await files.sync(handle));
  } finally { check(await files.close(handle)); }
  const { record_seq, record_hash } = contents.state.boundary;
  return { path, sha256: hash.digest("hex"), through_record_seq: record_seq, through_record_hash: record_hash };
}
function validateCleanup(saved: RetentionBaseline) {
  const pruned = new Set(saved.state.business.prunedTasks.map(task => task.task_id.toLowerCase()));
  for (const file of saved.cleanup) {
    if (!Number.isSafeInteger(file.byte_length) || file.byte_length < 0 || !/^[a-f0-9]{64}(?![\s\S])/u.test(file.sha256)) invalid();
    if (!file.path.startsWith(INITIAL_RUNTIME_PATHS.artifacts + "/")) continue;
    const task = artifactCleanupTask(file.path);
    if (!task || !pruned.has(task)) invalid();
  }
}
function restoreReceiptEpoch(state: State["business"], epoch: number): void {
  function setEpoch(entry: { receipt: unknown }): void {
    const checked = validReceipt(entry.receipt);
    if (!checked.valid) invalid();
    entry.receipt = { ...checked.value, storage_epoch: epoch };
  }
  for (const entry of state.facts) setEpoch(entry);
  for (const rows of [state.commits, state.settlements, state.positionAnchors, state.startup.originals,
    state.vision.observations, state.vision.windows, state.vision.finalReviews, state.vision.endpoints, state.refills.records]) {
    for (const [, entry] of rows) setEpoch(entry);
  }
  for (const [, segment] of state.segments.records) {
    setEpoch(segment.reserve);
    setEpoch(segment.window);
    if (segment.settle) setEpoch(segment.settle);
  }
}
export async function readRetentionBaseline(files: JournalReadPort, ref: PublicationGeneration["baseline"], epoch: number): Promise<RetentionBaseline> {
  const hash = createHash("sha256"), body = createHash("sha256"), decoder = new TextDecoder("utf-8", { fatal: true });
  let saved: RetentionBaseline | undefined, table: Map<string, Column>, count = 0, finished = false;
  const scalarFields = new Set<string>();
  function consume(line: Buffer) {
    if (finished || line.length > maxLineBytes) invalid();
    const data = parseRow(line, decoder);
    const kind: BaselineLineKind = data.kind;
    if (!saved) {
      const receipt = validReceipt(data.boundary);
      if (kind !== BaselineLineKind.Header || data.schema_version !== 1 || !receipt.valid
        || receipt.value.record_seq !== ref.through_record_seq || receipt.value.record_hash !== ref.through_record_hash) invalid();
      saved = { state: { business: new BusinessCommitState().checkpoint([]), archive: [], segments: [], boundary: receipt.value }, cleanup: [], evidence: [] };
      table = columns(saved);
    } else if (kind === BaselineLineKind.Footer) {
      if (data.count !== count || data.content_sha256 !== body.digest("hex") || [...table.values()].some(c => c.scalar && !scalarFields.has(c.field))) invalid();
      finished = true; return;
    } else {
      const col = table.get(data.field);
      if (kind !== BaselineLineKind.Data || !col || !Object.hasOwn(data, "value")) invalid();
      if (col.scalar) {
        if (scalarFields.has(col.field)) invalid();
        col.set(data.value); scalarFields.add(col.field);
      } else col.values.push(data.value);
      count++;
    }
    body.update(line);
  }
  await withPublicationFile(files, ref.path, async handle => {
    let offset = 0, carry: Buffer[] = [], length = 0;
    for (;;) {
      const { bytes, eof } = check(await files.read(handle, { offset, max_bytes: chunkSize }));
      if (bytes.length > chunkSize || (!bytes.length && !eof)) invalid();
      offset += bytes.length; hash.update(bytes);
      const chunk = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let start = 0, lf: number;
      while ((lf = chunk.indexOf(10, start)) >= 0) {
        const end = lf + 1;
        if (length + end - start > maxLineBytes) invalid();
        carry.push(chunk.subarray(start, end)); consume(Buffer.concat(carry)); carry = []; length = 0; start = end;
      }
      if (start !== chunk.length) { carry.push(chunk.subarray(start)); length += chunk.length - start; }
      if (length > maxLineBytes || (eof && length)) invalid();
      if (eof) break;
    }
  });
  if (!finished || !saved || hash.digest("hex") !== ref.sha256) invalid();
  validateArchive(saved.state.archive, ref.through_record_seq);
  validateCleanup(saved);
  restoreReceiptEpoch(saved.state.business, epoch);
  return saved;
}
