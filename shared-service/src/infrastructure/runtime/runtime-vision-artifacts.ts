import { createHash } from "node:crypto";
import { artifactFile, VisionArtifactStatus, type SavedVisionArtifact, type VisionArtifact } from "../../../../contracts/src/vision-artifact.js";
import { verifyCandidateFile, type CandidateReadPort, type FileReference } from "../persistence/file-verification.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { FileOpenMode, FileStatus, type FileHandle } from "../../ports/platform.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

function artifactDirectories(binding: VisionBinding) {
  const task = `${INITIAL_RUNTIME_PATHS.artifacts}/${binding.task_id.toLowerCase()}`;
  const action = `${task}/${binding.action_id.toLowerCase()}`;
  return { task, action };
}

export type CompleteArtifact = Extract<VisionArtifact, { status: VisionArtifactStatus.Complete }>;
export function artifactPath(binding: VisionBinding, artifact: VisionArtifact) {
  return artifactDirectories(binding).action + "/" + artifactFile(artifact).relative_path;
}
export function verifyArtifactFile(files: CandidateReadPort, path: string, artifact: CompleteArtifact, current: () => boolean,
  onRead?: (offset: number, bytes: Uint8Array) => void) {
  const port = { openExisting: (file: string) => files.openExisting(file, FileOpenMode.ReadArtifact), close: files.close.bind(files),
    read: async (handle: FileHandle, range: { offset: number; max_bytes: number }) => {
      if (!current()) throw new Error("视觉文件读取已取消。");
      const result = await files.read(handle, range);
      if (result.status === FileStatus.Ok) onRead?.(range.offset, result.value.bytes);
      return result;
    } };
  return verifyCandidateFile(port, { path, byte_length: artifact.size_bytes, sha256: artifact.hash },
    { read_chunk_bytes: 1_048_576, max_file_bytes: Number.MAX_SAFE_INTEGER - 1 });
}
export async function verifyVisionArtifact(files: RuntimeWritableFileSession, binding: VisionBinding, artifact: VisionArtifact, current: () => boolean) {
  if (artifact.status !== VisionArtifactStatus.Complete) return true;
  return (await verifyArtifactFile(files, artifactPath(binding, artifact), artifact, current)).ok;
}

async function partialArtifactFile(files: CandidateReadPort, path: string): Promise<FileReference | null> {
  const opened = await files.openExisting(path, FileOpenMode.ReadArtifact);
  if (opened.status === FileStatus.Fault) {
    if (opened.error.platform_code === "ENOENT") return null;
    throw new Error("无法打开待清理的视觉产物。");
  }
  const hash = createHash("sha256");
  let offset = 0;
  try {
    for (;;) {
      const result = await files.read(opened.value, { offset, max_bytes: 1_048_576 });
      if (result.status === FileStatus.Fault) throw new Error("视觉产物读取失败。");
      const { bytes, eof } = result.value;
      hash.update(bytes);
      offset += bytes.length;
      if (eof) return { path, byte_length: offset, sha256: hash.digest("hex") };
      if (!bytes.length) throw new Error("视觉产物读取未取得进展。");
    }
  } finally {
    const closed = await files.close(opened.value);
    if (closed.status === FileStatus.Fault) throw new Error("视觉产物文件关闭失败。");
  }
}

export async function captureArtifactCleanup(files: CandidateReadPort, rows: readonly SavedVisionArtifact[]): Promise<FileReference[]> {
  const references: FileReference[] = [];
  for (const { binding, artifact } of rows) {
    if (artifact.status === VisionArtifactStatus.Missing) continue;
    const path = artifactPath(binding, artifact);
    const file = artifact.status === VisionArtifactStatus.Complete
      ? { path, byte_length: artifact.size_bytes, sha256: artifact.hash }
      : await partialArtifactFile(files, path);
    if (file) references.push(file);
  }
  return references;
}

export async function prepareVisionArtifactDirectory(files: Pick<RuntimeWritableFileSession, "ensureDirectory">, binding: VisionBinding): Promise<string> {
  const { task, action } = artifactDirectories(binding);
  for (const path of [task, action]) {
    const result = await files.ensureDirectory(path);
    if (result.status !== FileStatus.Ok) throw new Error("视觉产物目录准备失败。");
  }
  return action;
}
