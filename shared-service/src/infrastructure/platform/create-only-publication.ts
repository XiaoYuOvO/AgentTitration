import { Type } from "@sinclair/typebox";
import { Sha256 } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { CreateOnlyPublicationInput } from "../../ports/platform.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";

export const PublicationSourceExpectationSchema = Type.Object({ byte_length: Type.Integer({ minimum: 0, maximum: 1048576 }), sha256: Sha256 }, { additionalProperties: false });
const validateSource = createValidator(PublicationSourceExpectationSchema);

export function normalizeCreateOnlyPaths(input: CreateOnlyPublicationInput) {
  const source_path = normalizeRuntimePath(input.source_path), target_path = normalizeRuntimePath(input.target_path);
  const source = source_path.split("/"), target = target_path.split("/");
  const target_name = target.pop()!;
  source.pop();
  if (source_path === target_path || source.join("/") !== target.join("/")) throw new RuntimePathError();
  const expectation = input.expected_source === undefined ? undefined : validateSource(input.expected_source);
  if (expectation && !expectation.valid) throw new RuntimePathError();
  return { source_path, target_path, target_name, ...(expectation?.valid ? { expected_source: { ...expectation.value } } : {}) };
}
