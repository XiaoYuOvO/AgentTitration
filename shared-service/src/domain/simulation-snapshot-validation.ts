import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { PlanLimits, SnapshotValidationIssue } from "../../../contracts/src/snapshot-validation.js";
import { validateSnapshotLayout } from "./simulation-snapshot-layout.js";
import { validateSnapshotResources } from "./simulation-snapshot-resources.js";

export function validateSimulationSnapshot(
  snapshot: SimulationSnapshot, limits: PlanLimits = createDefaultPlanLimits(),
): readonly SnapshotValidationIssue[] {
  return [...validateSnapshotLayout(snapshot), ...validateSnapshotResources(snapshot, limits)];
}
