export function findUnique<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  let matched = false;
  let result: T | undefined;
  for (const item of items) {
    if (!predicate(item)) continue;
    if (matched) return undefined;
    matched = true;
    result = item;
  }
  return result;
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  const keys = Object.keys(left);
  return Array.isArray(left) === Array.isArray(right) && keys.length === Object.keys(right).length
    && keys.every((key) => Object.hasOwn(right, key) && sameValue(Reflect.get(left, key), Reflect.get(right, key)));
}

export function sameFieldsExcept<T extends object>(before: T, after: T, changed: readonly (keyof T)[]): boolean {
  const keys = (value: T) => (Object.keys(value) as (keyof T)[]).filter(key => !changed.includes(key));
  const previous = keys(before);
  return previous.length === keys(after).length && previous.every(key => Object.hasOwn(after, key) && sameValue(before[key], after[key]));
}

export function matchesFieldChanges<T extends object>(before: T, after: T, changes: Partial<T>): boolean {
  const fields = Object.keys(changes) as (keyof T)[];
  return fields.every(field => Object.hasOwn(after, field) && sameValue(after[field], changes[field])) && sameFieldsExcept(before, after, fields);
}

export function immutableCopy<T>(value: T): T {
  const copied = structuredClone(value);
  function freeze(input: unknown): void {
    if (input === null || typeof input !== "object" || Object.isFrozen(input)) return;
    for (const child of Object.values(input)) freeze(child);
    Object.freeze(input);
  }
  freeze(copied);
  return copied;
}
