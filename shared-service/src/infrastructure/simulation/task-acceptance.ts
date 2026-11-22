import { TaskAcceptanceErrorCode, type TaskAcceptanceContext } from "../../application/tasks/core/task-acceptance.js";
import type { PlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { buildTaskAcceptance, TaskAcceptanceError } from "../../application/tasks/core/task-acceptance.js";
import { validateSimulationSnapshotInput } from "./snapshot-validation.js";

export function prepareTaskAcceptance(input: Readonly<{
  submitted_plan: unknown; snapshot: unknown; context: TaskAcceptanceContext; limits?: PlanLimits;
}>) {
  const limits = input.limits ?? createDefaultPlanLimits();
  const snapshot = validateSimulationSnapshotInput(input.snapshot, limits);
  if (!snapshot.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidSnapshot, snapshot.issues);
  return buildTaskAcceptance({ submitted_plan: input.submitted_plan, context: input.context, snapshot: snapshot.value, limits });
}
