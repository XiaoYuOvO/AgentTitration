export enum TaskStatus {
  Accepted = "accepted",
  Running = "running",
  Pausing = "pausing",
  Paused = "paused",
  Cancelling = "cancelling",
  Succeeded = "succeeded",
  Cancelled = "cancelled",
  Failed = "failed",
  Interrupted = "interrupted",
}
export enum PauseReason {
  ManualPause = "manual_pause",
  BudgetExhausted = "budget_exhausted",
  VisionUnavailable = "vision_unavailable",
  VisionTimeout = "vision_timeout",
  DeviceNotReady = "device_not_ready",
  DeviceFailure = "device_failure",
  DeviceUnknown = "device_unknown",
  StorageUnavailable = "storage_unavailable",
  SourceUnavailable = "source_unavailable",
  CapacityExceeded = "capacity_exceeded",
  PreconditionFailed = "precondition_failed",
  ConfigurationChanged = "configuration_changed",
  ResidueRemaining = "residue_remaining",
}
export enum TaskRequirementKind {
  BudgetRevision = "budget_revision",
  VisionReady = "vision_ready",
  Reconciliation = "reconciliation",
  DeviceReady = "device_ready",
  StorageVerification = "storage_verification",
}
export enum TaskAllowedOperation {
  Pause = "pause",
  Resume = "resume",
  Cancel = "cancel",
  ReviseBudget = "revise_budget",
  Reconcile = "reconcile",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const ActiveTaskStatusSchema = Type.Union(
  ([TaskStatus.Accepted, TaskStatus.Running, TaskStatus.Pausing, TaskStatus.Paused, TaskStatus.Cancelling] as const).map((value) => Type.Literal(value)),
);
export const TerminalTaskStatusSchema = Type.Union(
  ([TaskStatus.Succeeded, TaskStatus.Cancelled, TaskStatus.Failed, TaskStatus.Interrupted] as const).map((value) => Type.Literal(value)),
);
export const TaskStatusSchema = Type.Union([ActiveTaskStatusSchema, TerminalTaskStatusSchema]);
const reasons = [
  PauseReason.ManualPause, PauseReason.BudgetExhausted, PauseReason.VisionUnavailable, PauseReason.VisionTimeout, PauseReason.DeviceNotReady,
  PauseReason.DeviceFailure, PauseReason.DeviceUnknown, PauseReason.StorageUnavailable, PauseReason.SourceUnavailable, PauseReason.CapacityExceeded,
  PauseReason.PreconditionFailed, PauseReason.ConfigurationChanged, PauseReason.ResidueRemaining,
] as const;
export const PauseReasonSchema = Type.Union(reasons.map((value) => Type.Literal(value)));
export const TaskRequirementSchema = Type.Union([
  Type.Object({ kind: Type.Literal(TaskRequirementKind.BudgetRevision), action_id: Uuid, plan_revision: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskRequirementKind.VisionReady), vision_session_id: Uuid }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskRequirementKind.Reconciliation), reconciliation_id: Uuid, item_ids: Type.Array(Uuid, { uniqueItems: true }) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskRequirementKind.DeviceReady) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskRequirementKind.StorageVerification) }, { additionalProperties: false }),
]);
const operations = [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel, TaskAllowedOperation.ReviseBudget, TaskAllowedOperation.Reconcile] as const;
const fields = {
  pause_id: Uuid, action_id: Uuid, required_items: Type.Array(TaskRequirementSchema),
  reconciliation_id: Type.Union([Uuid, Type.Null()]),
};
export const TaskPauseSchema = Type.Union([
  Type.Object({
    ...fields, locked: Type.Literal(true), reason: PauseReasonSchema,
    allowed_operations: Type.Array(Type.Union([Type.Literal(TaskAllowedOperation.Cancel), Type.Literal(TaskAllowedOperation.Reconcile)]), { uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, locked: Type.Literal(false), reason: Type.Literal(PauseReason.BudgetExhausted),
    allowed_operations: Type.Array(Type.Union([Type.Literal(TaskAllowedOperation.Cancel), Type.Literal(TaskAllowedOperation.ReviseBudget)]), { uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, locked: Type.Literal(false), reason: Type.Exclude(PauseReasonSchema, Type.Literal(PauseReason.BudgetExhausted)),
    allowed_operations: Type.Array(Type.Union(operations.map((value) => Type.Literal(value))), { uniqueItems: true }),
  }, { additionalProperties: false }),
]);

export type TaskRequirement = DeepReadonly<Static<typeof TaskRequirementSchema>>;
export type TaskPause = DeepReadonly<Static<typeof TaskPauseSchema>>;
