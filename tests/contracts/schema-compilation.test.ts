import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import { Type } from "@sinclair/typebox";
import type { TSchema } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { JsonValueSchema } from "../../contracts/src/runtime.js";
import { createValidator } from "../../contracts/src/validation.js";

function baseline(schema: TSchema) {
  const ajv = new Ajv({ strict: true, allErrors: true, coerceTypes: false, removeAdditional: false, useDefaults: false });
  addFormats.default(ajv); ajv.addSchema(JsonValueSchema);
  return ajv.compile(schema);
}
const closed = { additionalProperties: false };
const item = Type.Object({ id: Type.String({ format: "uuid" }), count: Type.Integer({ minimum: 1 }) }, closed);
const schema = Type.Object({
  rows: Type.Array(item, { minItems: 1, uniqueItems: true }),
  pair: Type.Tuple([item, Type.Union([item, Type.Null()])]),
  named: Type.Record(Type.String({ pattern: "^[a-z]+$" }), item, closed),
}, closed);
const value = { rows: [{ id: "00000000-0000-4000-8000-000000000001", count: 1 }],
  pair: [{ id: "00000000-0000-4000-8000-000000000002", count: 2 }, null], named: {} };
function compare(schema: TSchema, inputs: readonly unknown[]) {
  const original = baseline(schema), shared = createValidator(schema, true);
  for (const input of inputs) {
    const before = structuredClone(input), valid = original(input), actual = shared(input);
    expect(actual.valid).toBe(valid); expect(input).toEqual(before);
    if (!actual.valid) {
      const expected = (original.errors ?? []).map(error => {
        const property: unknown = error.params["additionalProperty"] ?? error.params["missingProperty"];
        const suffix = typeof property === "string" ? `/${property.replaceAll("~", "~0").replaceAll("/", "~1")}` : "";
        return { path: `${error.instancePath}${suffix}`, code: error.keyword, message: error.message };
      });
      expect(actual.issues).toEqual(expected);
    } else expect(actual.value).toBe(input);
  }
}
describe("Schema 共享编译", () => {
  it("嵌套对象、联合、元组与记录保留原约束和完整错误字段", () => {
    const extra = structuredClone(value); Reflect.set(extra.rows[0]!, "a/b~c", true);
    compare(schema, [value, null, { ...value, extra: true }, extra,
      { ...value, rows: [{ id: "invalid", count: "1" }] }, { ...value, pair: [value.pair[0]] },
      { ...value, rows: [value.rows[0], value.rows[0]], named: { "1": value.rows[0] } }]);
  });
  it("复用编译不改写公开 Schema 或输入对象", () => {
    const before = JSON.stringify(schema), first = createValidator(schema), second = createValidator(schema, true);
    expect(first(value)).toEqual({ valid: true, value }); expect(second(value)).toEqual(first(value)); expect(JSON.stringify(schema)).toBe(before);
    compare(Type.Object({ payload: Type.Ref(JsonValueSchema) }, closed), [{ payload: { array: [1, false, null, { text: "ok" }] } }, { payload: undefined }, {}]);
  });
  it("依赖父对象类型的 required 联合保留原校验上下文", () => {
    const conditional = Type.Object({ first: Type.Optional(Type.Integer()), second: Type.Optional(Type.Integer()) },
      { ...closed, anyOf: [{ properties: { first: { type: "integer" } }, required: ["first"] },
        { properties: { second: { type: "integer" } }, required: ["second"] }] });
    compare(conditional, [{ first: 1 }, { second: 2 }, {}, { first: "1" }, { first: 1, extra: true }]);
    compare(Type.Unsafe({ type: "object", allOf: [{ properties: { count: { type: "integer", minimum: 1 } } }] }),
      [{ count: 1 }, { count: 0 }, null]);
    compare(Type.Unsafe({ type: "object", allOf: [{ properties: { count: { type: "integer" } } },
      { type: "object", allOf: [{ required: ["count"] }] }] }), [{ count: 1 }, {}, { count: "1" }, null]);
  });
  it("递归标识与局部引用保留原作用域", () => {
    const recursive = Type.Recursive(self => Type.Object({ count: Type.Integer(), next: Type.Union([self, Type.Null()]) }, closed),
      { $id: "urn:agent-titration:test-recursive:v1" });
    compare(recursive, [{ count: 1, next: { count: 2, next: null } }, { count: 1, next: { count: "2", next: null } }]);
    const local = Type.Unsafe({ $defs: { item: { type: "integer", minimum: 1 } }, type: "object", properties: { count: { $ref: "#/$defs/item" } },
      required: ["count"], additionalProperties: false });
    compare(local, [{ count: 1 }, { count: 0 }, { count: "1" }, { count: 1, extra: true }]);
  });
});
