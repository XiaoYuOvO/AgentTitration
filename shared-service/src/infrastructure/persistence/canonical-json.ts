export type JsonLimits = Readonly<{ max_bytes: number; max_depth: number }>;
export const DEFAULT_JSON_LIMITS: JsonLimits = { max_bytes: 1_048_576, max_depth: 64 };

export function canonicalJson(input: unknown, limits: JsonLimits = DEFAULT_JSON_LIMITS): string {
  if (!Number.isSafeInteger(limits.max_bytes) || limits.max_bytes < 1
    || !Number.isSafeInteger(limits.max_depth) || limits.max_depth < 1) {
    throw new Error("JSON limits must be positive safe integers.");
  }
  const parts: string[] = [];
  const ancestors = new Set<object>();
  let bytes = 0;
  function emit(text: string): void {
    bytes += Buffer.byteLength(text, "utf8");
    if (bytes > limits.max_bytes) throw new Error("JSON byte limit exceeded.");
    parts.push(text);
  }
  function string(value: string): void {
    if (value.length > limits.max_bytes) throw new Error("JSON byte limit exceeded.");
    for (let index = 0; index < value.length; index += 1) {
      const unit = value.charCodeAt(index);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const next = value.charCodeAt(index + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("Unpaired Unicode surrogate.");
        index += 1;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        throw new Error("Unpaired Unicode surrogate.");
      }
    }
    emit(JSON.stringify(value));
  }
  function visit(value: unknown, depth: number): void {
    if (depth > limits.max_depth) throw new Error("JSON depth limit exceeded.");
    if (value === null) { emit("null"); return; }
    if (typeof value === "string") { string(value); return; }
    if (typeof value === "boolean") { emit(value ? "true" : "false"); return; }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("Non-finite JSON number.");
      emit(JSON.stringify(value));
      return;
    }
    if (typeof value !== "object") throw new Error("Unsupported JSON value.");
    if (ancestors.has(value)) throw new Error("Cyclic JSON value.");
    if (Object.getOwnPropertySymbols(value).length) throw new Error("Symbol JSON key.");
    const array = Array.isArray(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (!array && prototype !== Object.prototype && prototype !== null) throw new Error("Non-JSON object prototype.");
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Object.keys(descriptors);
    if (array && keys.length !== value.length + 1) throw new Error("Sparse or extended JSON array.");
    ancestors.add(value);
    emit(array ? "[" : "{");
    const entries = array ? Array.from({ length: value.length }, (_, index) => String(index)) : keys.sort();
    for (let index = 0; index < entries.length; index += 1) {
      const key = entries[index];
      if (key === undefined) throw new Error("Missing JSON key.");
      const descriptor = descriptors[key];
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("Non-data JSON property.");
      if (index) emit(",");
      if (!array) { string(key); emit(":"); }
      visit(descriptor.value, depth + 1);
    }
    emit(array ? "]" : "}");
    ancestors.delete(value);
  }
  visit(input, 0);
  return parts.join("");
}
