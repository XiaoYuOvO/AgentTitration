import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, Uuid } from "./common.js";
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

const pumpStep = Type.Object({ delta_steps: Steps, speed_raw: NonNegativeInteger }, { additionalProperties: false });
export const CleanStrategyConfigurationSchema = Type.Object({
  waste_id: Uuid, intake_us: NonNegativeInteger, dispense_us: NonNegativeInteger,
  valve_settle_ms: NonNegativeInteger, before_dispense_wait_ms: NonNegativeInteger,
  aspirate: pumpStep, syringe_dispense: pumpStep, water_dispense: pumpStep,
}, { additionalProperties: false });
export const SimulationActionsSchema = Type.Object({
  syringe_capacity_nl: PositiveDecimalInteger,
  dropwise_portions: PositiveInteger, dropwise_interval_ms: NonNegativeInteger,
  pre_clean: Type.Object({ ...CleanStrategyConfigurationSchema.properties, cycles: PositiveInteger }, { additionalProperties: false }),
  post_clean: CleanStrategyConfigurationSchema, standalone_clean: CleanStrategyConfigurationSchema,
  shake: Type.Object({
    half_stroke_steps: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
    speed_raw: NonNegativeInteger, dwell_ms: NonNegativeInteger,
  }, { additionalProperties: false }),
  vision_final_review_timeout_ms: PositiveInteger,
}, { additionalProperties: false });
export type CleanStrategyConfiguration = Static<typeof CleanStrategyConfigurationSchema>;
export type SimulationActions = Static<typeof SimulationActionsSchema>;
