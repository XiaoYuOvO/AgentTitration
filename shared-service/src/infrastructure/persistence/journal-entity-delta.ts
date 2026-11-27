import { EntityKind } from "../../../../contracts/src/common.js";
import { CompactBusinessRecordSchema, type EntityEdit } from "../../../../contracts/src/journal-entity-delta.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { sameValue } from "../../domain/collections.js";
import type { RecordData } from "./journal-codec.js";

const validate = createValidator(CompactBusinessRecordSchema);
type Fields = Record<string, unknown>;
type BaseEntity = { version: number; value: object };
export type EntityDeltaSources = {
  peekTask(id: string): BaseEntity | null;
  peekDevice(id: string): BaseEntity | null;
};
const entityReaders = {
  [EntityKind.Task]: (sources: EntityDeltaSources, id: string) => sources.peekTask(id),
  [EntityKind.Device]: (sources: EntityDeltaSources, id: string) => sources.peekDevice(id),
};

function object(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compare(before: Fields, after: Fields, prefix: string[], edits: EntityEdit[]): void {
  for (const key of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, key)) edits.push([[...prefix, key]]);
  }
  for (const key of Object.keys(after).sort()) {
    const value = after[key];
    const previous = Object.hasOwn(before, key) ? before[key] : undefined;
    if (previous === value) continue;
    const at = [...prefix, key];
    if (object(previous) && object(value)) compare(previous, value, at, edits);
    else if (!sameValue(previous, value)) edits.push([at, value]);
  }
}

function compactChange(change: unknown, sources: EntityDeltaSources) {
  if (!object(change) || !(change.entity_kind === EntityKind.Task || change.entity_kind === EntityKind.Device) || typeof change.entity_id !== "string") return change;
  const current = entityReaders[change.entity_kind](sources, change.entity_id), replacement = change.replacement;
  if (!current || current.version !== change.expected_version || !object(replacement) || !object(replacement.value)) return change;
  const edits: EntityEdit[] = [];
  compare(current.value as Fields, replacement.value, [], edits);
  const result = { entity_kind: change.entity_kind, entity_id: change.entity_id, expected_version: current.version, edits };
  return Buffer.byteLength(JSON.stringify(result)) < Buffer.byteLength(JSON.stringify(change)) ? result : change;
}

export function compactRecord(record: RecordData, sources: EntityDeltaSources): RecordData {
  const { changes, ...fields } = record.payload as Fields;
  if (!Array.isArray(changes)) return record;
  const packed = changes.map(change => compactChange(change, sources));
  return packed.some((change, index) => change !== changes[index]) ? { ...record, payload: { ...fields, changes: packed } } : record;
}

export function isCompact(record: { payload?: unknown }): boolean {
  const payload = record.payload;
  return object(payload) && Array.isArray(payload.changes)
    && payload.changes.some(change => object(change) && Object.hasOwn(change, "edits"));
}

export function validateCompact(record: unknown) {
  const checked = validate(record);
  if (!checked.valid) throw new Error("Invalid compact journal record.");
  return checked.value;
}

function applyEdit(root: Fields, edit: EntityEdit): void {
  const keys = edit[0];
  let target = root;
  for (const key of keys.slice(0, -1)) {
    const child = Object.hasOwn(target, key) ? target[key] : undefined;
    if (!object(child)) throw new Error("Missing entity delta parent.");
    target = child;
  }
  const key = keys[keys.length - 1]!;
  if (edit.length === 2) Object.defineProperty(target, key, { value: edit[1], enumerable: true, configurable: true, writable: true });
  else if (!Object.hasOwn(target, key) || !Reflect.deleteProperty(target, key)) throw new Error("Missing field for entity delta deletion.");
}

export function expandCompact(record: RecordData, sources: EntityDeltaSources): RecordData {
  const { payload } = validateCompact(record);
  const changes = payload.changes.map(change => {
    if (!("edits" in change)) return change;
    const { entity_kind, entity_id, expected_version } = change;
    const previous = entityReaders[entity_kind](sources, entity_id);
    if (previous?.version !== expected_version) throw new Error("Entity delta version mismatch.");
    const value = JSON.parse(JSON.stringify(previous.value)) as Fields;
    for (const edit of change.edits) applyEdit(value, edit);
    return { entity_kind, entity_id, expected_version, replacement: { entity_kind, entity_id, version: expected_version + 1, value } };
  });
  return { ...record, payload: { ...record.payload, changes } };
}
