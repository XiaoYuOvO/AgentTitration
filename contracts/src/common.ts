export enum EntityKind {
  Task = "task",
  Device = "device",
  Inventory = "inventory",
}
import { Type } from "@sinclair/typebox";

export type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

export const SchemaVersion = Type.Literal(1);
export const SafeInteger = Type.Integer({
  minimum: Number.MIN_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER,
});
export const NonNegativeInteger = Type.Integer({
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
});
export const PositiveInteger = Type.Integer({
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
});
// 全字符断言避免 $ 接受末尾行分隔符。
export const DecimalInteger = Type.String({ pattern: "^(0|-?[1-9][0-9]*)(?![\\s\\S])" });
export const NonNegativeDecimalInteger = Type.String({ pattern: "^(0|[1-9][0-9]*)(?![\\s\\S])" });
export const PositiveDecimalInteger = Type.String({ pattern: "^[1-9][0-9]*(?![\\s\\S])" });
export const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
  minLength: 36, maxLength: 36,
});
export const UnixMilliseconds = Type.Integer({ minimum: -62_167_219_200_000, maximum: 253_402_300_799_999 });
export const Timestamp = Type.String({ format: "date-time" });
export const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$", minLength: 64, maxLength: 64 });
export const Rational = Type.Object(
  { numerator: DecimalInteger, denominator: PositiveDecimalInteger },
  { additionalProperties: false },
);
export enum ClientPurpose {
  Vision = "vision",
  Mcp = "mcp",
  Management = "management",
}
export const Purpose = Type.Enum(ClientPurpose);
