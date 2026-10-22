import { PlanSchema } from "../../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { analyzeTaskAcceptanceResources } from "../../domain/task-acceptance-resources.js";
import type { TaskResourcesAnalysis } from "../../domain/task-acceptance-resources.js";
import { validateSimulationSnapshotInput } from "./snapshot-validation.js";
import { validateTaskAcceptanceResourcesInput } from "./task-resource-input.js";

const validatePlan = createValidator(PlanSchema);

export function prepareTaskAcceptanceResources(input: Readonly<{
  submitted_plan: unknown; snapshot: unknown; resources: unknown; limits?: PlanLimits;
}>): ValidationResult<TaskResourcesAnalysis> {
  const plan = validatePlan(input.submitted_plan);
  if (!plan.valid) return plan;
  const limits = input.limits ?? createDefaultPlanLimits();
  const snapshot = validateSimulationSnapshotInput(input.snapshot, limits);
  if (!snapshot.valid) return { valid: false, issues: snapshot.issues.map((issue) => ({ ...issue, path: `/snapshot${issue.path}` })) };
  const resources = validateTaskAcceptanceResourcesInput(input.resources);
  if (!resources.valid) return { valid: false, issues: resources.issues.map((issue) => ({ ...issue, path: `/resources${issue.path}` })) };
  return analyzeTaskAcceptanceResources(plan.value, snapshot.value, resources.value, limits);
}
