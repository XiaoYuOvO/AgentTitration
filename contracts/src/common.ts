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
export const DecimalInteger = Type.String({ pattern: "^(0|-?[1-9][0-9]*)$" });
export const NonNegativeDecimalInteger = Type.String({ pattern: "^(0|[1-9][0-9]*)$" });
export const PositiveDecimalInteger = Type.String({ pattern: "^[1-9][0-9]*$" });
export const Uuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
export const Timestamp = Type.String({ format: "date-time" });
export const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
export const Rational = Type.Object(
  { numerator: DecimalInteger, denominator: PositiveDecimalInteger },
  { additionalProperties: false },
);
export const Purpose = Type.Union([
  Type.Literal("vision"),
  Type.Literal("mcp"),
  Type.Literal("management"),
]);
