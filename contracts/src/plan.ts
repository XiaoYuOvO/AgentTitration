export enum ActionType {
  Start = "start",
  Add = "add",
  Dropwise = "dropwise",
  Titrate = "titrate",
  Clean = "clean",
  Water = "water",
  Uv = "uv",
  Shake = "shake",
  Wait = "wait",
}
export enum ResiduePolicy { DiscardToWaste = "discard_to_waste", Manual = "manual" }
const actionTypeLabels: Readonly<Record<ActionType, string>> = Object.freeze({
  [ActionType.Start]: "启动", [ActionType.Add]: "添加", [ActionType.Dropwise]: "滴加", [ActionType.Titrate]: "滴定",
  [ActionType.Clean]: "清洗", [ActionType.Water]: "加水", [ActionType.Uv]: "UV", [ActionType.Shake]: "振荡", [ActionType.Wait]: "等待",
});
export function getActionTypeLabel(action: ActionType): string { return actionTypeLabels[action]; }
export function tryParseActionType(value: unknown): ActionType | undefined { return Object.values(ActionType).find((action) => action === value); }

import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";

const hole = { x: Type.Integer({ ...NonNegativeInteger, description: "来源格位的 x 逻辑索引，取自资源 grid.x。" }),
  y: Type.Integer({ ...NonNegativeInteger, description: "来源格位的 y 逻辑索引，取自资源 grid.y。" }) };
export const SourceSchema = Type.Union([
  Type.Object({ ...hole, depth_z: Type.Number({ minimum: 0, description: "已核实的绝对下针深度，单位 mm。" }) }, { additionalProperties: false }),
  Type.Object({ ...hole, immersion_mm: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "相对已登记液面的浸入量，单位 mm；此模式还需有效 Z 标定。" })) }, { additionalProperties: false }),
]);
const volume = Type.Number({ exclusiveMinimum: 0 });
const postClean = Type.Optional(NonNegativeInteger);
const transferFields = {
  source: SourceSchema,
  volume_ml: volume,
  target_tube: NonNegativeInteger,
  post_clean_count: postClean,
};

export const TitrationActionSchema = Type.Object(
  {
    action: Type.Literal(ActionType.Titrate),
    ...transferFields,
    residue_policy: Type.Optional(Type.Enum(ResiduePolicy)),
    vision_project_id: Uuid,
    vision_project_version: PositiveInteger,
  },
  { additionalProperties: false },
);

export const ActionSchema = Type.Union([
  Type.Object({ action: Type.Literal(ActionType.Start) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal(ActionType.Add), ...transferFields }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal(ActionType.Dropwise), ...transferFields }, { additionalProperties: false }),
  TitrationActionSchema,
  Type.Object(
    { action: Type.Literal(ActionType.Clean), cycles: PositiveInteger },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal(ActionType.Water), volume_ml: volume, target_tube: NonNegativeInteger },
    { additionalProperties: false },
  ),
  Type.Object({ action: Type.Literal(ActionType.Uv), volume_ml: volume }, { additionalProperties: false }),
  Type.Object(
    { action: Type.Literal(ActionType.Shake), cycles: PositiveInteger },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal(ActionType.Wait), seconds: Type.Number({ exclusiveMinimum: 0 }) },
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
