import { Ajv } from "ajv";
import addFormats from "ajv-formats";
import type { Static, TSchema } from "@sinclair/typebox";
import type { ErrorObject, ValidateFunction } from "ajv";
import { JsonValueSchema } from "./runtime.js";
import { ReferencedSchemaCompiler } from "./schema-compilation.js";

const ajv = new Ajv({
  strict: true,
  allErrors: true,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
  inlineRefs: false,
});
addFormats.default(ajv);
ajv.addSchema(JsonValueSchema);
const compiler = new ReferencedSchemaCompiler(ajv);
const compiled = new WeakMap<TSchema, ValidateFunction>();
const warmed = new WeakSet<TSchema>();

export type SchemaIssue = Readonly<{
  path: string;
  code: string;
  message: string;
}>;

export type ValidationResult<T> =
  | { valid: true; value: T }
  | { valid: false; issues: SchemaIssue[] };

function issuePath(error: ErrorObject): string {
  const additional: unknown = error.params["additionalProperty"];
  const missing: unknown = error.params["missingProperty"];
  const property = typeof additional === "string" ? additional : missing;
  const suffix = typeof property === "string" ? `/${property.replaceAll("~", "~0").replaceAll("/", "~1")}` : "";
  return `${error.instancePath}${suffix}`;
}

export function createValidator<S extends TSchema>(schema: S, warmup = false): (input: unknown) => ValidationResult<Static<S>> {
  let cached = compiled.get(schema);
  if (!cached) {
    cached = ajv.compile(compiler.schema(schema));
    compiled.set(schema, cached);
  }
  const validate = cached as ValidateFunction<Static<S>>;
  if (warmup && !warmed.has(schema)) {
    validate(null);
    warmed.add(schema);
  }
  return (input) => {
    if (validate(input)) return { valid: true, value: input };
    return {
      valid: false,
      issues: (validate.errors ?? []).map((error) => ({
        path: issuePath(error),
        code: error.keyword,
        message: error.message ?? "字段不符合接口定义。",
      })),
    };
  };
}
