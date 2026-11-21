export enum ResourceInputCode {
  InvalidConfiguration = "INVALID_CONFIGURATION",
  InvalidHash = "INVALID_HASH",
}
import { createHash } from "node:crypto";
import { TaskAcceptanceResourcesSchema } from "../../../../contracts/src/task-acceptance-resources.js";
import type { TaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { SchemaIssue, ValidationResult } from "../../../../contracts/src/validation.js";
import { canonicalJsonFragments } from "../persistence/canonical-json.js";

const validateStructure = createValidator(TaskAcceptanceResourcesSchema);

export function validateTaskAcceptanceResourcesInput(input: unknown): ValidationResult<TaskAcceptanceResources> {
  const structure = validateStructure(input);
  if (!structure.valid) return structure;
  const projects = structure.value.projects;
  let encoded: readonly string[];
  try {
    encoded = canonicalJsonFragments(structure.value, projects.map((project) => project.content));
  } catch {
    return { valid: false, issues: [{ path: "", code: ResourceInputCode.InvalidConfiguration, message: "受理资源包无法按规范编码。" }] };
  }
  const issues: SchemaIssue[] = [];
  projects.forEach((project, index) => {
    const hash = createHash("sha256").update(encoded[index]!, "utf8").digest("hex");
    if (hash !== project.content_hash) issues.push({
      path: `/projects/${index}/content_hash`, code: ResourceInputCode.InvalidHash, message: "项目内容与固定哈希不一致。",
    });
  });
  return issues.length === 0 ? structure : { valid: false, issues };
}
