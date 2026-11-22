import { EntityKind } from "../../../../contracts/src/common.js";
import { TaskLogEntrySchema } from "../../../../contracts/src/task-log.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { TaskLogEntry } from "../../../../contracts/src/task-log.js";
import type { RecordData } from "./journal-codec.js";

function taskId(change: unknown): string | null {
  return change !== null && typeof change === "object" && "entity_kind" in change && change.entity_kind === EntityKind.Task
    && "entity_id" in change && typeof change.entity_id === "string" ? change.entity_id.toLowerCase() : null;
}
export type ArchivedRecord = Readonly<{ owners: readonly string[]; record: RecordData }>;

export class RetainedJournalHistory {
  private rows: ArchivedRecord[] = [];
  private segments = new Set<string>();

  restore(rows: readonly ArchivedRecord[], segments: readonly string[]): void {
    this.rows = [...rows];
    this.segments = new Set(segments);
  }
  include(record: RecordData): void {
    this.segments.add(record.segment_id);
    const entry = archiveRecord(record);
    if (entry) this.rows.push(entry);
  }
  retained(expired: ReadonlySet<string>) {
    return { archive: retainArchive(this.rows, expired), segments: [...this.segments] };
  }
}

export function archiveRecord(record: RecordData): ArchivedRecord | null {
  const owners = new Set<string>();
  if (record.correlation.task_id) owners.add(record.correlation.task_id.toLowerCase());
  if ("changes" in record.payload && Array.isArray(record.payload.changes)) for (const change of record.payload.changes) {
    const id = taskId(change); if (id) owners.add(id);
  }
  return owners.size ? { owners: [...owners], record } : null;
}
export function retainArchive(rows: readonly ArchivedRecord[], expired: ReadonlySet<string>): ArchivedRecord[] {
  return rows.flatMap(({ owners, record }) => {
    const retained = owners.filter(id => !expired.has(id));
    if (retained.length === 0) return [];
    if (retained.length === owners.length) return [{ owners, record }];
    const payload = record.payload;
    const changes = "changes" in payload && Array.isArray(payload.changes)
      ? payload.changes.filter((change: unknown) => !expired.has(taskId(change) ?? "")) : undefined;
    return [{ owners: retained, record: changes ? { ...record, payload: { ...payload, changes } } : record }];
  });
}
export function archiveIndex(rows: readonly ArchivedRecord[]): Map<string, TaskLogEntry[]> {
  const index = new Map<string, TaskLogEntry[]>();
  for (const { owners, record } of rows) {
    const { payload: _payload, ...metadata } = record;
    for (const task_id of owners) {
      const list = index.get(task_id) ?? [];
      list.push({ ...metadata, task_id }); index.set(task_id, list);
    }
  }
  return index;
}


const validLog = createValidator(TaskLogEntrySchema);
export function validateArchive(rows: readonly ArchivedRecord[], boundary: number): void {
  let previous = 0;
  for (const { record, owners } of rows) {
    const { payload: _payload, ...meta } = record;
    if (!Array.isArray(owners) || owners.length === 0 || owners.length !== new Set(owners).size || meta.record_seq <= previous
      || meta.record_seq > boundary || !owners.every(task_id => validLog({ ...meta, task_id }).valid)) throw new Error("Invalid retained task history.");
    previous = meta.record_seq;
  }
}
