export type JsonLimits = Readonly<{ max_bytes: number; max_depth: number }>;
export const DEFAULT_JSON_LIMITS: JsonLimits = { max_bytes: 1_048_576, max_depth: 64 };

export function canonicalJson(input: unknown, limits: JsonLimits = DEFAULT_JSON_LIMITS): string {
  return canonicalJsonParts(input, limits).join("");
}

export function canonicalJsonFragments(input: unknown, objects: readonly object[]): readonly string[] {
  const fragments = new Map<object, string | undefined>(objects.map((object) => [object, undefined]));
  canonicalJsonParts(input, DEFAULT_JSON_LIMITS, fragments);
  return objects.map((object) => {
    const encoded = fragments.get(object);
    if (encoded === undefined) throw new Error("JSON fragment is outside the input.");
    return encoded;
  });
}

function canonicalJsonParts(input: unknown, limits: JsonLimits, fragments?: Map<object, string | undefined>): string[] {
  if (!Number.isSafeInteger(limits.max_bytes) || limits.max_bytes < 1
    || !Number.isSafeInteger(limits.max_depth) || limits.max_depth < 1) {
    throw new Error("JSON limits must be positive safe integers.");
  }
  const parts: string[] = [];
  const ancestors = new Set<object>();
  let bytes = 0;
  function emit(text: string): void {
    bytes += text.length === 1 ? 1 : Buffer.byteLength(text, "utf8");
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
  function emitScalar(value: unknown): boolean {
    if (value === null) { emit("null"); return true; }
    if (typeof value === "string") { string(value); return true; }
    if (typeof value === "boolean") { emit(value ? "true" : "false"); return true; }
    if (typeof value !== "number") return false;
    if (!Number.isFinite(value)) throw new Error("Non-finite JSON number.");
    emit(JSON.stringify(value));
    return true;
  }
  function inspectContainer(value: object) {
    if (Object.getOwnPropertySymbols(value).length) throw new Error("Symbol JSON key.");
    const array = Array.isArray(value);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (!array && prototype !== Object.prototype && prototype !== null) throw new Error("Non-JSON object prototype.");
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Object.keys(descriptors);
    if (array && keys.length !== value.length + 1) throw new Error("Sparse or extended JSON array.");
    return array ? { array: true as const, descriptors, keys, value } : { array: false as const, descriptors, keys, value };
  }
  function emitContainer(value: object, depth: number): void {
    const { array, descriptors, keys, value: container } = inspectContainer(value);
    ancestors.add(value);
    emit(array ? "[" : "{");
    if (!array) keys.sort();
    const length = array ? container.length : keys.length;
    for (let index = 0; index < length; index += 1) {
      const key = array ? String(index) : keys[index]!;
      const descriptor = descriptors[key];
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("Non-data JSON property.");
      if (index) emit(",");
      if (!array) { string(key); emit(":"); }
      visit(descriptor.value, depth + 1);
    }
    emit(array ? "]" : "}");
    ancestors.delete(value);
  }
  function visit(value: unknown, depth: number): void {
    if (depth > limits.max_depth) throw new Error("JSON depth limit exceeded.");
    if (emitScalar(value)) return;
    if (value === null || typeof value !== "object") throw new Error("Unsupported JSON value.");
    if (ancestors.has(value)) throw new Error("Cyclic JSON value.");
    const start = parts.length;
    emitContainer(value, depth);
    if (fragments?.has(value)) fragments.set(value, parts.slice(start).join(""));
  }
  visit(input, 0);
  return parts;
}
