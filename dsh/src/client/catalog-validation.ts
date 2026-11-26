import { FormatRegistry, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { FormatDefinition } from "ajv";
import { fullFormats } from "ajv-formats/dist/formats.js";
import { JsonValueSchema } from "../../../contracts/src/runtime.js";

const date = fullFormats.date as FormatDefinition<string>;
if (typeof date.validate !== "function") throw new Error("缺少批次日期格式校验器。");
FormatRegistry.Set("date", date.validate);
const timestamp = fullFormats["date-time"] as FormatDefinition<string>;
if (typeof timestamp.validate !== "function") throw new Error("缺少时间戳格式校验器。");
FormatRegistry.Set("date-time", timestamp.validate);

export function checkCatalog<S extends TSchema>(schema: S, value: unknown): value is Static<S> {
  return Value.Check(schema, [JsonValueSchema], value);
}
