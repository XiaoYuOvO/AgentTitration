import type { VisionBinding } from "../../../contracts/src/vision-session.js";
import { sameValue } from "./collections.js";

export function visionScope(binding: VisionBinding) {
  const { task_version: _task, device_version: _device, progress_seq: _progress, ...scope } = binding;
  return scope;
}

export function sameVisionScope(left: VisionBinding | null, right: VisionBinding | null): boolean {
  return left !== null && right !== null && sameValue(visionScope(left), visionScope(right));
}
