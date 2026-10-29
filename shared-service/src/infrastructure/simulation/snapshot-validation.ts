export enum SnapshotInputCode {
  InvalidHash = "INVALID_HASH",
}
import { SimulationSnapshotSchema } from "../../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createDefaultPlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import type { PlanLimits } from "../../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { validateSimulationSnapshot } from "../../domain/simulation-snapshot-validation.js";
import { hasValidSimulationSnapshotHash } from "./snapshot-fixture.js";

const validateStructure = createValidator(SimulationSnapshotSchema);

export function validateSimulationSnapshotInput(
  input: unknown, limits: PlanLimits = createDefaultPlanLimits(),
): ValidationResult<SimulationSnapshot> {
  const structure = validateStructure(input);
  if (!structure.valid) return structure;
  let validHash: boolean;
  try {
    validHash = hasValidSimulationSnapshotHash(structure.value);
  } catch {
    return { valid: false, issues: [{ path: "/content_hash", code: SnapshotInputCode.InvalidHash, message: "模拟快照内容无法按规范编码。" }] };
  }
  if (!validHash) {
    return { valid: false, issues: [{ path: "/content_hash", code: SnapshotInputCode.InvalidHash, message: "模拟快照内容与哈希不一致。" }] };
  }
  const issues = validateSimulationSnapshot(structure.value, limits);
  return issues.length === 0 ? structure : { valid: false, issues: [...issues] };
}
