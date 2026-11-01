import type { CreateOnlyPublicationInput } from "../../ports/platform.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";

export function normalizeCreateOnlyPaths(input: CreateOnlyPublicationInput) {
  const source_path = normalizeRuntimePath(input.source_path), target_path = normalizeRuntimePath(input.target_path);
  const source = source_path.split("/"), target = target_path.split("/");
  const target_name = target.pop()!;
  source.pop();
  if (source_path === target_path || source.join("/") !== target.join("/")) throw new RuntimePathError();
  return { source_path, target_path, target_name };
}
