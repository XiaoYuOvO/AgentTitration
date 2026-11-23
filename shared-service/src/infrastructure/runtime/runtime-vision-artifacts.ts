import { artifactFile, VisionArtifactStatus, type VisionArtifact } from "../../../../contracts/src/vision-artifact.js";
import { verifyCandidateFile } from "../persistence/file-verification.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { FileStatus } from "../../ports/platform.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

function artifactDirectories(binding: VisionBinding) {
  const task = `${INITIAL_RUNTIME_PATHS.artifacts}/${binding.task_id.toLowerCase()}`;
  const action = `${task}/${binding.action_id.toLowerCase()}`;
  return { task, action };
}

export async function verifyVisionArtifact(files: RuntimeWritableFileSession, binding: VisionBinding, artifact: VisionArtifact, current: () => boolean) {
  if (artifact.status !== VisionArtifactStatus.Complete) return true;
  const path = artifactDirectories(binding).action + "/" + artifactFile(artifact).relative_path;
  const port = { openExisting: files.openExisting.bind(files), close: files.close.bind(files),
    read: (handle: Parameters<typeof files.read>[0], range: Parameters<typeof files.read>[1]) => {
      if (!current()) throw new Error("视觉连接已释放。");
      return files.read(handle, range);
    } };
  const verified = await verifyCandidateFile(port, { path, byte_length: artifact.size_bytes, sha256: artifact.hash },
    { read_chunk_bytes: 1_048_576, max_file_bytes: Number.MAX_SAFE_INTEGER - 1 });
  return verified.ok;
}

export async function prepareVisionArtifactDirectory(files: Pick<RuntimeWritableFileSession, "ensureDirectory">, binding: VisionBinding): Promise<string> {
  const { task, action } = artifactDirectories(binding);
  for (const path of [task, action]) {
    const result = await files.ensureDirectory(path);
    if (result.status !== FileStatus.Ok) throw new Error("视觉产物目录准备失败。");
  }
  return action;
}
