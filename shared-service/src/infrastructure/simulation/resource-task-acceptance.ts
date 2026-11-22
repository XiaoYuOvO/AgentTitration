import { TaskAcceptanceErrorCode, type TaskAcceptanceContext } from "../../application/tasks/core/task-acceptance.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { buildResourceTaskAcceptance, TaskAcceptanceError } from "../../application/tasks/core/task-acceptance.js";
import { validateSimulationSnapshotInput } from "./snapshot-validation.js";
import { validateTaskAcceptanceResourcesInput } from "./task-resource-input.js";

export function prepareResourceTaskAcceptance(input: Readonly<{
  submitted_plan: unknown; snapshot: unknown; resources: unknown; context: TaskAcceptanceContext; limits?: PlanLimits;
}>) {
  const limits = input.limits ?? createDefaultPlanLimits();
  const snapshot = validateSimulationSnapshotInput(input.snapshot, limits);
  if (!snapshot.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidSnapshot, snapshot.issues);
  const resources = validateTaskAcceptanceResourcesInput(input.resources);
  if (!resources.valid) throw new TaskAcceptanceError(TaskAcceptanceErrorCode.InvalidResources, resources.issues.map((issue) => ({
    ...issue, path: `/resources${issue.path}`,
  })));
  return buildResourceTaskAcceptance({
    submitted_plan: input.submitted_plan, snapshot: snapshot.value, resources: resources.value, context: input.context, limits,
  });
}
