import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveDecimalInteger, PositiveInteger } from "./common.js";
import { Identifier, Steps } from "./device.js";

const fields = {
  direction: Type.Union([Type.Literal(1), Type.Literal(-1)]),
  logic_to_steps: Type.Object({ numerator: PositiveDecimalInteger, denominator: PositiveDecimalInteger }, { additionalProperties: false }),
  min_position: Steps, max_position: Steps, max_delta: PositiveInteger,
  min_speed: NonNegativeInteger, max_speed: NonNegativeInteger, speed_raw: NonNegativeInteger,
  operation_timeout_ms: PositiveInteger,
  ref_kind: Type.Union([Type.Literal("NONE"), Type.Literal("MANUAL")]),
  home_group: Type.Union([Identifier, Type.Null()]),
  capabilities: Type.Object({
    motion: Type.Boolean(), manual_reference: Type.Boolean(), home: Type.Boolean(),
    abort: Type.Boolean(), stop_feedback: Type.Boolean(), counter: Type.Boolean(),
  }, { additionalProperties: false }),
};
export const ResourceConfigurationSchema = Type.Union([
  Type.Object({
    ...fields, board: Type.Literal("B1"),
    channels: Type.Array(Type.Integer({ minimum: 0, maximum: 3 }), { minItems: 1, maxItems: 2, uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, board: Type.Literal("B2"),
    channels: Type.Array(Type.Integer({ minimum: 0, maximum: 4 }), { minItems: 1, maxItems: 2, uniqueItems: true }),
  }, { additionalProperties: false }),
]);
export type ResourceConfiguration = Static<typeof ResourceConfigurationSchema>;
