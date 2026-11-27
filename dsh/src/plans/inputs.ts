import { Type, type Static } from "@sinclair/typebox";
import { PlanSchema } from "../../../contracts/src/plan.js";

import { PreflightTargetSchema } from "../../../contracts/src/plan-preflight.js";

const name = Type.String({ minLength: 1, maxLength: 120, pattern: "^\\S(?:[\\s\\S]*\\S)?$" });
const closed = { additionalProperties: false } as const;
export const CheckSavedPlanSchema = Type.Object({ name, ...PreflightTargetSchema.properties }, closed);
export type CheckSavedPlan = Static<typeof CheckSavedPlanSchema>;
export const SavePlanSchema = Type.Object({ name, notes: Type.String({ minLength: 1, maxLength: 8000 }),
  expected_revision: Type.Integer({ minimum: 0, description: "新计划填 0，更新时填写读取的 revision。" }), ...PlanSchema.properties }, closed);
export const QueryPlansSchema = Type.Object({ name: Type.Optional(name), after: Type.Optional(name),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })) }, { ...closed,
  if: { properties: { name }, required: ["name"] }, then: { properties: { after: false, limit: false } } });
export const PlanSummarySchema = Type.Object({ name, revision: Type.Integer({ minimum: 1 }), updated_at: Type.String(),
  step_count: Type.Integer({ minimum: 1 }) }, closed);
export const PlanPageSchema = Type.Object({ items: Type.Array(PlanSummarySchema), next_after: Type.Union([name, Type.Null()]) }, closed);
export const SavedPlanSchema = Type.Object({ ...PlanSummarySchema.properties, notes: SavePlanSchema.properties.notes, ...PlanSchema.properties }, closed);
export type SavePlan = Static<typeof SavePlanSchema>;
export type QueryPlans = Static<typeof QueryPlansSchema>;
