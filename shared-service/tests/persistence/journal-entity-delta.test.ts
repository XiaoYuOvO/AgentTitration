import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { compactRecord, expandCompact } from "../../src/infrastructure/persistence/journal-entity-delta.js";
import type { RecordData } from "../../src/infrastructure/persistence/journal-codec.js";

it("实体差分区分删除、置空与数组替换，保留基值并校验前一版本", () => {
  const id = randomUUID(), fixed = "A".repeat(500);
  const shared = { removed: 1, nullable: 2 };
  const before = { fixed, nested: shared, unchanged: shared, items: [1, 2] };
  const after = { fixed, nested: { nullable: null }, unchanged: shared, items: [1, 3] };
  const sources = { peekTask: () => ({ version: 1, value: before }), peekDevice: () => null };
  const change = { entity_kind: EntityKind.Task, entity_id: id, expected_version: 1,
    replacement: { entity_kind: EntityKind.Task, entity_id: id, version: 2, value: after } };
  const record: RecordData = { schema_version: 1, record_seq: 2, recorded_at: new Date().toISOString(),
    event_type: JournalEventType.TaskControlCommitted, event_id: randomUUID(), service_instance_id: randomUUID(), segment_id: randomUUID(),
    prev_record_hash: "0".repeat(64), record_hash: "1".repeat(64), correlation: {},
    payload: { commit_id: randomUUID(), input_event_ids: [], settlement_keys: [], changes: [change] } };
  const stored = compactRecord(record, sources);
  expect(stored.payload).toMatchObject({ changes: [{ edits: [
    [["items"], [1, 3]], [["nested", "removed"]], [["nested", "nullable"], null],
  ] }] });
  expect(expandCompact(stored, sources)).toEqual(record);
  expect(before.nested).toEqual({ removed: 1, nullable: 2 });
  expect(() => expandCompact(stored, { ...sources, peekTask: () => ({ version: 2, value: after }) })).toThrow("version mismatch");
});
