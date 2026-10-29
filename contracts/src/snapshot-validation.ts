export enum SnapshotValidationCode {
  DuplicateId = "DUPLICATE_ID",
  DuplicateGrid = "DUPLICATE_GRID",
  InvalidReference = "INVALID_REFERENCE",
  InvalidPrecision = "INVALID_PRECISION",
  OutOfRange = "OUT_OF_RANGE",
  InvalidConfiguration = "INVALID_CONFIGURATION",
  ZeroSteps = "ZERO_STEPS",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const PlanLimitsSchema = Type.Object({
  max_actions: PositiveInteger, max_count: PositiveInteger, max_wait_ms: PositiveInteger,
}, { additionalProperties: false });
export type PlanLimits = DeepReadonly<Static<typeof PlanLimitsSchema>>;

export function createDefaultPlanLimits(): PlanLimits {
  return { max_actions: 1000, max_count: 10_000, max_wait_ms: 86_400_000 };
}

export const SnapshotValidationIssueSchema = Type.Object({
  path: Type.String({ pattern: "^/", minLength: 1 }),
  code: Type.Enum(SnapshotValidationCode),
  message: Type.String({ minLength: 1 }),
}, { additionalProperties: false });
export type SnapshotValidationIssue = DeepReadonly<Static<typeof SnapshotValidationIssueSchema>>;
export const SnapshotValidationIssuesSchema = Type.Array(SnapshotValidationIssueSchema);
