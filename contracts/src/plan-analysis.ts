import { ActionType } from "./plan.js";
import { DeviceResource } from "./device.js";
export enum PlanIssueCode {
  InvalidActionOrder = "INVALID_ACTION_ORDER",
  InvalidReference = "INVALID_REFERENCE",
  InvalidPrecision = "INVALID_PRECISION",
  OutOfRange = "OUT_OF_RANGE",
  MissingInitialVolume = "MISSING_INITIAL_VOLUME",
  CapacityExceeded = "CAPACITY_EXCEEDED",
  ZeroSteps = "ZERO_STEPS",
  InsufficientSteps = "INSUFFICIENT_STEPS",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { FixedPlanSchema } from "./simulation-task.js";
import { TaskCommitCorrelationSchema } from "./task-commit.js";

export const PlanIssueSchema = Type.Object({
  path: Type.String({ pattern: "^/", minLength: 1 }),
  code: Type.Enum(PlanIssueCode),
  message: Type.String({ minLength: 1 }),
  action_index: Type.Optional(NonNegativeInteger), target_tube: Type.Optional(NonNegativeInteger),
  minimum_request_nl: Type.Optional(PositiveDecimalInteger), maximum_portions: Type.Optional(NonNegativeDecimalInteger),
}, { additionalProperties: false });
export type PlanIssue = DeepReadonly<Static<typeof PlanIssueSchema>>;

const liquidFields = {
  action_index: NonNegativeInteger, source_id: Uuid, batch_id: Type.Union([Uuid, Type.Null()]),
  requested_nl: PositiveDecimalInteger, total_steps: PositiveDecimalInteger,
  nominal_volume_nl: Type.Object({ numerator: PositiveDecimalInteger, denominator: PositiveDecimalInteger }, { additionalProperties: false }),
  calibration_id: Uuid, calibration_version: PositiveInteger,
};
const liquid = Type.Union([
  Type.Object({ ...liquidFields, action: Type.Union([Type.Literal(ActionType.Add), Type.Literal(ActionType.Dropwise), Type.Literal(ActionType.Titrate)]),
    pump: Type.Literal(DeviceResource.Syringe), batch_id: Uuid, target_tube: NonNegativeInteger,
  }, { additionalProperties: false }),
  Type.Object({ ...liquidFields, action: Type.Literal(ActionType.Water), pump: Type.Literal(DeviceResource.Syringe), target_tube: NonNegativeInteger }, { additionalProperties: false }),
  Type.Object({ ...liquidFields, action: Type.Literal(ActionType.Uv), pump: Type.Literal(DeviceResource.Uv), target_tube: Type.Null() }, { additionalProperties: false }),
]);
export const PlanAnalysisSchema = Type.Object({
  fixed_plan: FixedPlanSchema,
  liquid_actions: Type.Array(liquid),
  wait_actions: Type.Array(Type.Object({ action_index: NonNegativeInteger, duration_ms: PositiveDecimalInteger }, { additionalProperties: false })),
  target_totals: Type.Array(Type.Object({
    tube_id: NonNegativeInteger, capacity_nl: PositiveDecimalInteger, initial_nl: NonNegativeDecimalInteger,
    planned_nl: NonNegativeDecimalInteger, maximum_nl: NonNegativeDecimalInteger,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type PlanAnalysis = DeepReadonly<Static<typeof PlanAnalysisSchema>>;
export const PlanAnalysisResultSchema = Type.Union([
  Type.Object({ valid: Type.Literal(true), value: PlanAnalysisSchema }, { additionalProperties: false }),
  Type.Object({ valid: Type.Literal(false), issues: Type.Array(PlanIssueSchema, { minItems: 1 }) }, { additionalProperties: false }),
]);
export type PlanAnalysisResult = DeepReadonly<Static<typeof PlanAnalysisResultSchema>>;

export const TaskAcceptanceContextSchema = Type.Object({
  task_id: Uuid, action_ids: Type.Array(Uuid, { minItems: 1, uniqueItems: true }), commit_id: Uuid,
  correlation: Type.Pick(TaskCommitCorrelationSchema, ["purpose", "session_id", "request_id", "task_id", "operation_id", "logical_operation_id"]),
  now_ms: Type.Integer({ minimum: -62_167_219_200_000, maximum: 253_402_300_799_999 }),
}, { additionalProperties: false });
export type TaskAcceptanceContext = DeepReadonly<Static<typeof TaskAcceptanceContextSchema>>;
