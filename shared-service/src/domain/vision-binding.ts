import type { VisionBinding } from "../../../contracts/src/vision-session.js";
import { sameValue } from "./collections.js";

export function sameVisionScope(left: VisionBinding | null, right: VisionBinding | null): boolean {
  return left !== null && right !== null && sameValue({ ...left, task_version: 0, device_version: 0, progress_seq: 0 },
    { ...right, task_version: 0, device_version: 0, progress_seq: 0 });
}
