import type { Ajv } from "ajv";
import type { TSchema } from "@sinclair/typebox";

type SchemaObject = Record<string, unknown>;
function object(value: unknown): value is SchemaObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function scoped(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(scoped);
  if (!object(value)) return false;
  if ("$id" in value || "$defs" in value || "definitions" in value) return true;
  const required = value["required"], properties = value["properties"];
  if (Array.isArray(required) && required.some(name => typeof name === "string" && (!object(properties) || !Object.hasOwn(properties, name)))) return true;
  if (typeof value["$ref"] === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(value["$ref"])) return true;
  return Object.values(value).some(scoped);
}

export class ReferencedSchemaCompiler {
  private readonly transformed = new WeakMap<object, SchemaObject>();
  private readonly definitions = new Map<string, string>();
  constructor(private readonly ajv: Ajv) {}
  schema(schema: TSchema): SchemaObject {
    return scoped(schema) ? schema : this.reference(schema);
  }
  private child(value: unknown): unknown {
    return object(value) ? this.reference(value) : value;
  }
  private reference(schema: SchemaObject): SchemaObject {
    const cached = this.transformed.get(schema); if (cached) return cached;
    const result = { ...schema };
    for (const key of ["properties", "patternProperties"]) {
      const children = schema[key];
      if (object(children)) result[key] = Object.fromEntries(Object.entries(children).map(([name, child]) => [name, this.child(child)]));
    }
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      const children = schema[key];
      if (Array.isArray(children)) result[key] = children.map(child => this.child(child));
    }
    const items = schema["items"];
    if (items !== undefined) result["items"] = Array.isArray(items) ? items.map(child => this.child(child)) : this.child(items);
    for (const key of ["additionalProperties", "additionalItems", "not", "contains", "propertyNames", "if", "then", "else"]) {
      if (object(schema[key])) result[key] = this.child(schema[key]);
    }
    const compound = "properties" in result || "patternProperties" in result || "items" in result
      || "anyOf" in result || "oneOf" in result || "allOf" in result;
    if (!compound || typeof result["type"] !== "string" || "$ref" in result) { this.transformed.set(schema, result); return result; }
    const content = JSON.stringify(result);
    let id = this.definitions.get(content);
    if (!id) {
      id = `urn:agent-titration:compiled-schema:${this.definitions.size}`;
      this.ajv.addSchema(result, id); this.definitions.set(content, id);
    }
    const reference = { $ref: id };
    this.transformed.set(schema, reference); return reference;
  }
}
