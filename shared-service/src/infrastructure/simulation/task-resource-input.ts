export enum ResourceInputCode {
  InvalidConfiguration = "INVALID_CONFIGURATION",
}
import { TaskAcceptanceResourcesSchema } from "../../../../contracts/src/task-acceptance-resources.js";
import type { TaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "../persistence/canonical-json.js";

const validateStructure = createValidator(TaskAcceptanceResourcesSchema);

export function validateTaskAcceptanceResourcesInput(input: unknown): ValidationResult<TaskAcceptanceResources> {
  const structure = validateStructure(input);
  if (!structure.valid) return structure;
  try {
    canonicalJson(structure.value);
  } catch {
    return { valid: false, issues: [{ path: "", code: ResourceInputCode.InvalidConfiguration, message: "受理资源包无法按规范编码。" }] };
  }
  return structure;
}
