import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";

export const ActiveTaskStatusSchema = Type.Union(
  (["accepted", "running", "pausing", "paused", "cancelling"] as const).map((value) => Type.Literal(value)),
);
export const TerminalTaskStatusSchema = Type.Union(
  (["succeeded", "cancelled", "failed", "interrupted"] as const).map((value) => Type.Literal(value)),
);
export const TaskStatusSchema = Type.Union([ActiveTaskStatusSchema, TerminalTaskStatusSchema]);
const reasons = [
  "manual_pause", "budget_exhausted", "vision_unavailable", "vision_timeout", "device_not_ready",
  "device_failure", "device_unknown", "storage_unavailable", "source_unavailable", "capacity_exceeded",
  "precondition_failed", "configuration_changed",
] as const;
export const PauseReasonSchema = Type.Union(reasons.map((value) => Type.Literal(value)));
export const TaskRequirementSchema = Type.Union([
  Type.Object({ kind: Type.Literal("budget_revision"), action_id: Uuid, plan_revision: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("vision_ready"), vision_session_id: Uuid }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("reconciliation"), reconciliation_id: Uuid, item_ids: Type.Array(Uuid, { uniqueItems: true }) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("device_ready") }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal("storage_verification") }, { additionalProperties: false }),
]);
const operations = ["resume", "cancel", "revise_budget", "reconcile"] as const;
const fields = {
  pause_id: Uuid, action_id: Uuid, required_items: Type.Array(TaskRequirementSchema),
  reconciliation_id: Type.Union([Uuid, Type.Null()]),
};
export const TaskPauseSchema = Type.Union([
  Type.Object({
    ...fields, locked: Type.Literal(true), reason: PauseReasonSchema,
    allowed_operations: Type.Array(Type.Union([Type.Literal("cancel"), Type.Literal("reconcile")]), { uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, locked: Type.Literal(false), reason: Type.Literal("budget_exhausted"),
    allowed_operations: Type.Array(Type.Union([Type.Literal("cancel"), Type.Literal("revise_budget")]), { uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, locked: Type.Literal(false), reason: Type.Exclude(PauseReasonSchema, Type.Literal("budget_exhausted")),
    allowed_operations: Type.Array(Type.Union(operations.map((value) => Type.Literal(value))), { uniqueItems: true }),
  }, { additionalProperties: false }),
]);
export type TaskStatus = Static<typeof TaskStatusSchema>;
export type TaskRequirement = DeepReadonly<Static<typeof TaskRequirementSchema>>;
export type TaskPause = DeepReadonly<Static<typeof TaskPauseSchema>>;
