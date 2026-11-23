import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { EntityKind } from "../../../contracts/src/common.js";
import { expandCompact, isCompact } from "../../src/infrastructure/persistence/journal-entity-delta.js";
import type { PublicationGeneration } from "../../src/infrastructure/persistence/publication-types.js";

import type { JournalReadPort } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { readRetentionBaseline } from "../../src/infrastructure/persistence/retention-baseline.js";

export async function logicalFileBytes(runtime: string, path: string) {
  const target = join(runtime, path);
  try { return await readFile(target); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT" && /^journal\/[a-z0-9-]+\.jsonl$/iu.test(path))) throw error;
    return zstdDecompressSync(await readFile(target + ".zstd"));
  }
}

type Entity = { entity_kind: EntityKind; entity_id: string; version: number; value: object };

export class JournalTestProjection {
  private readonly entities = new Map<string, { version: number; value: object }>();
  peekTask(id: string) { return this.entities.get(EntityKind.Task + id) ?? null; }
  peekDevice(id: string) { return this.entities.get(EntityKind.Device + id) ?? null; }

  remember(entity: Entity) { this.entities.set(entity.entity_kind + entity.entity_id, entity); }

  read(line: string) {
    const raw = JSON.parse(line);
    const row = isCompact(raw) ? expandCompact(raw, this) : raw;
    for (const change of row.payload.changes ?? []) if (change.replacement) this.remember(change.replacement);
    return row;
  }
}

export function journalRecords(bytes: Buffer) {
  const projection = new JournalTestProjection();
  return bytes.toString("utf8").trimEnd().split("\n").filter(Boolean).map(line => projection.read(line));
}

export async function activeJournalRecords(runtime: string, generation: PublicationGeneration, files: JournalReadPort) {
  const projection = new JournalTestProjection();
  if (generation.baseline.through_record_seq > 0) {
    const baseline = await readRetentionBaseline(files, generation.baseline, 1);
    for (const entity of baseline.state.business.entities) projection.remember(entity);
  }
  for (const segment of generation.closed_segments) {
    const bytes = await logicalFileBytes(runtime, segment.path);
    for (const line of bytes.subarray(0, segment.byte_length).toString("utf8").trimEnd().split("\n").filter(Boolean)) projection.read(line);
  }
  const bytes = await readFile(join(runtime, generation.active_segment.path));
  return bytes.toString("utf8").trimEnd().split("\n").filter(Boolean).map(line => projection.read(line));
}
