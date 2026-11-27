import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Timestamp, Uuid } from "./common.js";
import { ApiErrorCode } from "./runtime.js";
import { PlanSchema } from "./plan.js";
import { GeometryIssueSchema, HoleSchema } from "./layout-fixtures.js";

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
export const PlanPreflightViewSchema = Type.Object({
  ...PreflightTargetSchema.properties, service_instance_id: Uuid, checked_at: Timestamp,
  ready: Type.Boolean(), issues: Type.Array(PreflightIssueSchema),
}, { additionalProperties: false });
export type PlanPreflightInput = Static<typeof PlanPreflightInputSchema>;
export type PreflightIssue = Static<typeof PreflightIssueSchema>;
export type PlanPreflightView = Static<typeof PlanPreflightViewSchema>;
