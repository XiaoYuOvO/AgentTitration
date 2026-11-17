import assert from "node:assert/strict";
import test from "node:test";
import { writeSchemaIndex } from "../scripts/write-schema-index.mjs";

async function written(schemas) {
  const chunks = [];
  await writeSchemaIndex({ async writeFile(text, encoding) { assert.equal(encoding, "utf8"); chunks.push(text); } }, schemas);
  return chunks.join("");
}
test("schema index preserves JSON structure, order, indentation and final newline", async () => {
  const schemas = { "中文\"name": { type: "object", properties: { value: { anyOf: [{ type: "string", enum: ["a\nb", "中文"] }, { type: "null" }] } },
    required: ["value"], additionalProperties: false }, Array: { type: "array", items: [{ type: "integer" }, { type: "boolean" }], minItems: 2 } };
  assert.equal(await written(schemas), `${JSON.stringify({ schema_version: 1, schemas }, null, 2)}\n`);
  assert.equal(await written({}), `${JSON.stringify({ schema_version: 1, schemas: {} }, null, 2)}\n`);
});
test("schema index writes each root before serializing the next root", async () => {
  const events = [], chunks = [];
  const schemas = { A: { toJSON() { events.push("serialize:A"); return { type: "string" }; } },
    B: { toJSON() { events.push("serialize:B"); return { type: "integer" }; } } };
  await writeSchemaIndex({ async writeFile(text) { events.push("write"); chunks.push(text); } }, schemas);
  const first = events.indexOf("serialize:A"), next = events.indexOf("serialize:B");
  assert(first >= 0 && next > first);
  assert(events.slice(first + 1, next).includes("write"));
  assert.equal(chunks.join(""), `${JSON.stringify({ schema_version: 1, schemas }, null, 2)}\n`);
});
