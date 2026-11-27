import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Timestamp, Uuid } from "./common.js";
import { ApiErrorCode } from "./runtime.js";
import { PlanSchema } from "./plan.js";
import { GeometryIssueSchema, HoleSchema } from "./layout-fixtures.js";
import { Steps } from "./device.js";
import { TransferLocationKind } from "./action-subprogress.js";

export enum PreflightPage {
  Plans = "plans", Sources = "sources", Layout = "layout", Calibration = "calibration", Cameras = "cameras", Issues = "issues",
}
export enum PreflightState { Blocked = "blocked", Pending = "pending" }
export enum PreflightRole { Operator = "operator", Agent = "agent", Administrator = "administrator" }
const purpose = Type.Union([Type.Literal(ClientPurpose.Mcp), Type.Literal(ClientPurpose.Management)]);
export const PreflightTargetSchema = Type.Object({ revision: PositiveInteger, mock: Type.Boolean(), purpose }, { additionalProperties: false });
export const PlanPreflightInputSchema = Type.Object({ ...PlanSchema.properties, ...PreflightTargetSchema.properties }, { additionalProperties: false });
export const PreflightIssueSchema = Type.Object({
  id: Type.String(), code: Type.Enum(ApiErrorCode), resource: Type.String(), message: Type.String(), remedy: Type.String(),
  page: Type.Enum(PreflightPage), role: Type.Enum(PreflightRole), state: Type.Enum(PreflightState), depends_on: Type.Array(Type.String()),
  geometry: Type.Optional(Type.Object({ layout_version: PositiveInteger, work_hole: HoleSchema, ...GeometryIssueSchema.properties }, { additionalProperties: false })),
}, { additionalProperties: false });
const displayMl = Type.String({ pattern: "^(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$" });
const optionalMl = Type.Union([displayMl, Type.Null()]);
export const SourceBudgetSchema = Type.Object({
  source_id: Uuid, label: Type.String(), required_ml: displayMl, cleaning_ml: displayMl,
  remaining_ml: optionalMl, reserved_ml: optionalMl, shortage_ml: optionalMl,
  calibrations: Type.Array(Type.Object({ calibration_id: Uuid, version: PositiveInteger }, { additionalProperties: false })),
}, { additionalProperties: false });
export type SourceBudget = Static<typeof SourceBudgetSchema>;
const maybeSteps = Type.Union([Steps, Type.Null()]);
const PositionPreviewSchema = Type.Object({
  layout_version: PositiveInteger, config_version: PositiveInteger, lateral_max_steps: Steps, current_z_steps: maybeSteps,
  lift_z_steps: maybeSteps, locations: Type.Array(Type.Object({
    path: Type.String(), kind: Type.Enum(TransferLocationKind), x_steps: Steps, y_steps: Steps, z_steps: Steps, post_lift_z_steps: Steps,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export type PositionPreview = Static<typeof PositionPreviewSchema>;
export const PlanPreflightViewSchema = Type.Object({
  ...PreflightTargetSchema.properties, service_instance_id: Uuid, checked_at: Timestamp,
  ready: Type.Boolean(), issues: Type.Array(PreflightIssueSchema), source_budgets: Type.Optional(Type.Array(SourceBudgetSchema)),
  position_preview: Type.Optional(PositionPreviewSchema),
}, { additionalProperties: false });
export type PlanPreflightInput = Static<typeof PlanPreflightInputSchema>;
export type PreflightIssue = Static<typeof PreflightIssueSchema>;
export type PlanPreflightView = Static<typeof PlanPreflightViewSchema>;
