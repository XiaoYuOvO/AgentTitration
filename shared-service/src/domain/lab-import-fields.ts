import { ApiErrorCode, type ApiError, type JsonObject, type JsonValue } from "../../../contracts/src/runtime.js";
import { sameValue } from "./collections.js";

export class LabImportIssue extends Error {
  readonly api: ApiError;
  constructor(code: ApiErrorCode, path: string, message: string) {
    super(message);
    this.api = { code, message, details: { path } };
  }
}
export function invalidField(path: string, message: string): never { throw new LabImportIssue(ApiErrorCode.ValidationFailed, path, message); }
export function conflict(path: string): never { throw new LabImportIssue(ApiErrorCode.PreconditionFailed, path, "文件和现场数据同时修改了该字段。"); }
const isObject = (value: unknown): value is JsonObject => value !== null && typeof value === "object" && !Array.isArray(value);
const identities = new Set(["batch_id", "drug_id", "source_id", "layout_id", "waste_id", "camera_position_id", "valve_water", "water_pump", "uv_pump", "syringe_clean"]);
export function sameField(key: string, left: JsonValue, right: JsonValue): boolean {
  if (identities.has(key) && typeof left === "string" && typeof right === "string") return left.toLowerCase() === right.toLowerCase();
  return sameValue(left, right);
}
export function rowKey(row: JsonObject, key: string): string { return String(row[key]).toLowerCase(); }

export class ImportFields {
  readonly paths: string[] = [];
  object(base: JsonObject, edited: JsonObject, live: JsonObject, path: string): JsonObject {
    const merged = { ...live };
    for (const [key, value] of Object.entries(edited)) {
      if (!sameField(key, base[key]!, value)) merged[key] = this.field(key, base[key]!, value, live[key]!, path + "/" + key);
    }
    return merged;
  }
  private field(key: string, base: JsonValue, edited: JsonValue, live: JsonValue, path: string): JsonValue {
    if (isObject(base) && isObject(edited) && isObject(live)) return this.object(base, edited, live, path);
    if (!sameField(key, base, live)) conflict(path);
    this.paths.push(path);
    return edited;
  }

  positions(base: readonly JsonObject[], edited: readonly JsonObject[], live: readonly JsonObject[], key: string, path: string): JsonObject[] {
    const original = new Map(base.map(row => [rowKey(row, key), row])), current = new Map(live.map(row => [rowKey(row, key), row]));
    const seen = new Set<string>();
    for (const [index, row] of edited.entries()) {
      const id = rowKey(row, key), location = path + "/" + index, before = original.get(id), now = current.get(id);
      if (seen.has(id)) invalidField(location + "/" + key, "文件中的位置身份重复。");
      seen.add(id);
      if (sameValue(before, row)) continue;
      if (!before && !now) { this.paths.push(location); current.set(id, row); continue; }
      if (!before || !now) conflict(location);
      current.set(id, this.object(before, row, now, location));
    }
    return [...current.values()];
  }
}
