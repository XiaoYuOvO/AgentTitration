import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { FileStatus } from "../../ports/platform.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

export async function prepareVisionArtifactDirectory(files: Pick<RuntimeWritableFileSession, "ensureDirectory">, binding: VisionBinding): Promise<string> {
  const task = `${INITIAL_RUNTIME_PATHS.artifacts}/${binding.task_id.toLowerCase()}`;
  const action = `${task}/${binding.action_id.toLowerCase()}`;
  for (const path of [task, action]) {
    const result = await files.ensureDirectory(path);
    if (result.status !== FileStatus.Ok) throw new Error("视觉产物目录准备失败。");
  }
  return action;
}
