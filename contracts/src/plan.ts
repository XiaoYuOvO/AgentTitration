import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";

export const SourceSchema = Type.Object(
  { x: NonNegativeInteger, y: NonNegativeInteger, depth_z: Type.Number({ minimum: 0 }) },
  { additionalProperties: false },
);
const volume = Type.Number({ exclusiveMinimum: 0 });
const postClean = Type.Optional(NonNegativeInteger);
const transferFields = {
  source: SourceSchema,
  volume_ml: volume,
  target_tube: NonNegativeInteger,
  post_clean_count: postClean,
};

export const ActionSchema = Type.Union([
  Type.Object({ action: Type.Literal("启动") }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal("添加"), ...transferFields }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal("滴加"), ...transferFields }, { additionalProperties: false }),
  Type.Object(
    {
      action: Type.Literal("滴定"),
      ...transferFields,
      vision_project_id: Uuid,
      vision_project_version: PositiveInteger,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("清洗"), cycles: PositiveInteger },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("加水"), volume_ml: volume, target_tube: NonNegativeInteger },
    { additionalProperties: false },
  ),
  Type.Object({ action: Type.Literal("UV"), volume_ml: volume }, { additionalProperties: false }),
  Type.Object(
    { action: Type.Literal("振荡"), cycles: PositiveInteger },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("等待"), seconds: Type.Number({ exclusiveMinimum: 0 }) },
    { additionalProperties: false },
  ),
]);

export const PlanFields = {
  move_list: Type.Array(ActionSchema, { minItems: 1 }),
  initial_volumes_ml: Type.Optional(
    Type.Record(NonNegativeDecimalInteger, Type.Number({ minimum: 0 }), {
      additionalProperties: false,
    }),
  ),
};
export const PlanSchema = Type.Object(PlanFields, { additionalProperties: false });
export type Action = Static<typeof ActionSchema>;
export type ActionName = Action["action"];
export type Plan = Static<typeof PlanSchema>;
export type Source = Static<typeof SourceSchema>;
export type ActionOf<A extends ActionName> = Extract<Action, { action: A }>;
