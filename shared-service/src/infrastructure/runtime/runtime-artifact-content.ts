import { createHash } from "node:crypto";
import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../../contracts/src/service-requests.js";
import { artifactFile, VisionArtifactStatus, type SavedVisionArtifact } from "../../../../contracts/src/vision-artifact.js";
import { FileOpenMode, FileStatus } from "../../ports/platform.js";
import type { ArtifactContent } from "../../ports/requests.js";
import { CandidateErrorCode, CandidatePhase, type CandidateReadPort, type CandidateVerificationError } from "../persistence/file-verification.js";
import { FileSessionErrorCode } from "../platform/file-session-protocol.js";
import { artifactPath, verifyArtifactFile } from "./runtime-vision-artifacts.js";

type Range = Readonly<{ start: number; end: number }>;
type Block = Readonly<{ offset: number; length: number; hash: Buffer }>;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

function suffixRange(length: string | undefined, size: number): Range | undefined {
  if (!length || BigInt(length) === 0n) return;
  const suffix = BigInt(length);
  return { start: suffix >= BigInt(size) ? 0 : size - Number(suffix), end: size - 1 };
}
function byteRange(header: string | undefined, size: number): Range | undefined {
  if (header === undefined) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size) return;
  const [, first, last] = match;
  const total = BigInt(size);
  if (!first) return suffixRange(last, size);
  const start = BigInt(first), end = last ? BigInt(last) : total - 1n;
  if (start >= total || start > end) return;
  return { start: Number(start), end: end >= total ? size - 1 : Number(end) };
}

function recordBlock(blocks: Block[], range: Range, offset: number, bytes: Uint8Array) {
  const start = Math.max(range.start, offset), end = Math.min(range.end + 1, offset + bytes.length);
  if (start < end) blocks.push({ offset: start, length: end - start, hash: digest(bytes.subarray(start - offset, end - offset)) });
}

async function* readBlocks(files: CandidateReadPort, path: string, blocks: readonly Block[], current: () => boolean) {
  if (!blocks.length) return;
  const opened = await files.openExisting(path, FileOpenMode.ReadArtifact);
  if (opened.status !== FileStatus.Ok) throw new Error("产物文件无法打开。");
  try {
    for (const { offset, length, hash } of blocks) {
      if (!current()) throw new Error("产物读取已取消。");
      const part = await files.read(opened.value, { offset, max_bytes: length });
      if (part.status !== FileStatus.Ok || !current() || part.value.bytes.length !== length || !hash.equals(digest(part.value.bytes))) throw new Error("产物内容或读取权限已变化。");
      yield part.value.bytes;
    }
  } finally {
    const closed = await files.close(opened.value);
    if (closed.status !== FileStatus.Ok) throw new Error("产物文件关闭失败。");
  }
}

function fileError(error: CandidateVerificationError) {
  if (error.phase === CandidatePhase.Open && error.platform_fault?.platform_code === "ENOENT") return rejected(ApiErrorCode.NotFound, "产物文件缺失。");
  if (error.code === CandidateErrorCode.HashMismatch || error.code === CandidateErrorCode.LengthMismatch || error.code === FileSessionErrorCode.UnsafePath)
    return rejected(ApiErrorCode.PreconditionFailed, "文件与产物登记不符。");
  return rejected(ApiErrorCode.StorageUnavailable, "产物文件读取失败。");
}

export class RuntimeArtifactContent {
  constructor(private readonly files: CandidateReadPort, private readonly find: (id: string) => SavedVisionArtifact | undefined) {}
  async read(id: string, header: string | undefined, authorized: () => boolean): Promise<QueryResult<ArtifactContent>> {
    const row = this.find(id);
    if (!row || row.artifact.status === VisionArtifactStatus.Missing) return rejected(ApiErrorCode.NotFound, "产物不存在。");
    const { artifact, binding, event_id } = row;
    if (artifact.status !== VisionArtifactStatus.Complete) return rejected(ApiErrorCode.PreconditionFailed, "产物尚未完成。");
    const size = artifact.size_bytes, range = byteRange(header, size);
    if (!range) return { status: QueryStatus.Ok, data: { status: 416, size } };
    const path = artifactPath(binding, artifact), blocks: Block[] = [];
    const current = () => authorized() && this.find(id)?.event_id === event_id;
    const verified = await verifyArtifactFile(this.files, path, artifact, current, (offset, bytes) => recordBlock(blocks, range, offset, bytes));
    if (!verified.ok) return fileError(verified.error);
    if (!current()) return rejected(ApiErrorCode.PreconditionFailed, "产物登记或读取权限已变化。");
    const file = artifactFile(artifact);
    return { status: QueryStatus.Ok, data: { status: header === undefined ? 200 : 206, size, ...range,
      media: file.content_type, filename: file.relative_path, body: readBlocks(this.files, path, blocks, current) } };
  }
}
