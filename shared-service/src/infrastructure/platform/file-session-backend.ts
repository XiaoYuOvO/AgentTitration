import { createHash } from "node:crypto";
import {
  closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, unlinkSync, writeSync,
} from "node:fs";
import type { BigIntStats } from "node:fs";
import { win32 } from "node:path";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { FileStatus, FileOpenMode } from "../../ports/platform.js";
import type { FileResult, PlatformFault, PublicationSourceExpectation } from "../../ports/platform.js";
import { FILE_SESSION_LIMITS, FileSessionErrorCode, FileSessionOp, FileSessionTechnicalOperation, fileSessionFault } from "./file-session-protocol.js";
import type { FileSessionFaultOperation } from "./file-session-protocol.js";
import { INITIAL_RUNTIME_PATHS } from "../../../../contracts/src/service-config.js";
import { FileSessionPath, type FilePublicationPaths } from "./file-session-paths.js";
import { createRuntimeWin32Api, replaceWindowsFile, Win32CallError } from "./win32-runtime.js";

import { ZstdJournalFile } from "./zstd-journal-file.js";

export enum FileBackendPhase {
  New = "new",
  Ready = "ready",
  Closed = "closed",
  Invalidated = "invalidated",
}

type ReadRange = Readonly<{ offset: number; max_bytes: number }>;
type AppendInput = Readonly<{ expected_offset: number; bytes: Uint8Array }>;
type FileEntry = Readonly<{ fd: number; stats: BigIntStats; writable: boolean; compressed?: ZstdJournalFile }>;
type Directory = Readonly<{ path: string; stats: BigIntStats }>;
class FileBackendError extends Error {
  constructor(readonly reason: FileSessionErrorCode, message: string) { super(message); }
}

const ok = <T>(value: T): FileResult<T> => ({ status: FileStatus.Ok, value });
const fault = (error: PlatformFault): FileResult<never> => ({ status: FileStatus.Fault, error });

function fsCode(cause: unknown): string | number | null {
  if (cause instanceof Win32CallError) return cause.code;
  return cause instanceof Error && "code" in cause && typeof cause.code === "string" ? cause.code : null;
}

function describeFault(operation: FileSessionFaultOperation, cause: unknown): PlatformFault {
  const reason = cause instanceof FileBackendError ? cause.reason : FileSessionErrorCode.PlatformError;
  return fileSessionFault(operation, reason, cause instanceof Error ? cause.message : String(cause), fsCode(cause));
}

function sameFile(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function assertPath(actual: string, expected: string): void {
  if (win32.toNamespacedPath(actual).toLowerCase() !== win32.toNamespacedPath(expected).toLowerCase()) {
    throw new FileBackendError(FileSessionErrorCode.UnsafePath, "运行路径解析到其他目录项。");
  }
}

function inspect(path: string, volume?: bigint): BigIntStats {
  const stats = lstatSync(path, { bigint: true });
  if (stats.isSymbolicLink() || (volume !== undefined && stats.dev !== volume)) {
    throw new FileBackendError(FileSessionErrorCode.UnsafePath, "运行路径含重解析条目或跨卷。");
  }
  assertPath(realpathSync.native(path), path);
  return stats;
}

function inspectDirectory(path: string, volume?: bigint): Directory {
  const stats = inspect(path, volume);
  if (!stats.isDirectory()) throw new FileBackendError(FileSessionErrorCode.UnsafePath, "运行路径需要普通目录。");
  return { path, stats };
}

function openRoot(expected: RuntimeDirectoryIdentity, runtime: ReturnType<typeof createRuntimeWin32Api>): Directory {
  const handle = runtime.openDirectoryNoFollow(expected.canonical_path);
  try {
    const actual = runtime.inspectDirectory(handle);
    if (actual.identity.volume_id !== expected.volume_id || actual.identity.directory_file_id !== expected.directory_file_id) {
      throw new FileBackendError(FileSessionErrorCode.RootIdentityMismatch, "根目录对象与持有凭据不匹配。");
    }
    if (actual.filesystem !== "NTFS" || (actual.drive_type !== 2 && actual.drive_type !== 3)) {
      throw new FileBackendError(FileSessionErrorCode.UnsupportedFilesystem, "文件会话要求本机 NTFS。");
    }
    return inspectDirectory(actual.identity.canonical_path);
  } finally {
    runtime.close(handle);
  }
}

const existingOpenFlags = {
  [FileOpenMode.Read]: "r",
  [FileOpenMode.ReadArtifact]: "r",
  [FileOpenMode.ReadSegment]: "r",
  [FileOpenMode.Append]: "r+",
} satisfies Record<FileOpenMode, string>;

function openFile(path: string, volume: bigint, mode: FileOpenMode | undefined, opened?: () => void): FileEntry {
  const existing = mode === undefined ? undefined : inspect(path, volume);
  if (existing && !existing.isFile()) throw new FileBackendError(FileSessionErrorCode.UnsafePath, "运行路径需要普通文件。");
  const flags = mode === undefined ? "wx+" : existingOpenFlags[mode];
  const fd = openSync(path, flags);
  opened?.();
  try {
    const stats = fstatSync(fd, { bigint: true });
    if (mode === FileOpenMode.ReadArtifact && stats.nlink !== 1n) throw new FileBackendError(FileSessionErrorCode.UnsafePath, "视觉产物需要单一文件链接。");
    const named = existing ?? inspect(path, volume);
    if (!stats.isFile() || !sameFile(stats, named)) {
      throw new FileBackendError(FileSessionErrorCode.UnsafePath, "打开的文件对象与运行路径不匹配。");
    }
    return { fd, stats, writable: flags !== "r" };
  } catch (cause) {
    closeSync(fd);
    throw cause;
  }
}

function readFileRange(fd: number, { offset, max_bytes }: ReadRange): { bytes: Uint8Array; eof: boolean } {
  const size = fstatSync(fd, { bigint: true }).size;
  const available = size - BigInt(offset);
  if (available <= 0n) return { bytes: new Uint8Array(), eof: true };
  const requested = available < BigInt(max_bytes) ? Number(available) : max_bytes;
  const bytes = new Uint8Array(requested);
  const count = requested === 0 ? 0 : readSync(fd, bytes, 0, requested, offset);
  return { bytes: count === bytes.length ? bytes : bytes.slice(0, count), eof: BigInt(count) >= available };
}

function writeFull(fd: number, input: AppendInput): number {
  let written = 0;
  while (written < input.bytes.length) {
    const count = writeSync(fd, input.bytes, written, input.bytes.length - written, input.expected_offset + written);
    if (count === 0) throw new FileBackendError(FileSessionErrorCode.PlatformError, "写入未取得进展。");
    written += count;
  }
  return input.expected_offset + written;
}

function verifySource(file: FileEntry, expected: PublicationSourceExpectation): void {
  if (file.stats.size !== BigInt(expected.byte_length)) {
    throw new FileBackendError(FileSessionErrorCode.SourceContentMismatch, "源文件长度与发布依据不符。");
  }
  const hash = createHash("sha256");
  const bytes = new Uint8Array(Math.min(65_536, expected.byte_length));
  let offset = 0;
  while (offset < expected.byte_length) {
    const length = Math.min(bytes.length, expected.byte_length - offset);
    const count = readSync(file.fd, bytes, 0, length, offset);
    if (count === 0) break;
    hash.update(bytes.subarray(0, count));
    offset += count;
  }
  if (offset !== expected.byte_length || hash.digest("hex") !== expected.sha256) {
    throw new FileBackendError(FileSessionErrorCode.SourceContentMismatch, "源文件内容与发布依据不符。");
  }
}
function verifiedFileStats(path: string, volume: bigint, expected: PublicationSourceExpectation): BigIntStats {
  const entry = openFile(path, volume, FileOpenMode.Read);
  try { verifySource(entry, expected); return entry.stats; }
  finally { closeSync(entry.fd); }
}

function requireSameFile(path: string, stats: BigIntStats): void {
  if (!sameFile(inspect(path, stats.dev), stats)) throw new FileBackendError(FileSessionErrorCode.UnsafePath, "目录项的文件对象发生变化。");
}

export function createFileSessionBackend(identity: RuntimeDirectoryIdentity, writable = false) {
  let native: ReturnType<typeof createRuntimeWin32Api>;
  const files = new Map<number, FileEntry>();
  let phase = FileBackendPhase.New, root: Directory, nextId = 1;
  let failure: PlatformFault | undefined;

  function result<T>(operation: FileSessionFaultOperation, callback: () => T, uncertain: () => boolean = () => false): FileResult<T> {
    try { return ok(callback()); }
    catch (cause) {
      const detail = describeFault(operation, cause);
      const unknownOutcome = uncertain();
      if (unknownOutcome || detail.code === FileSessionErrorCode.RootIdentityMismatch) {
        phase = FileBackendPhase.Invalidated;
        failure = { ...detail, write_outcome: unknownOutcome ? WriteOutcome.Uncertain : WriteOutcome.NotStarted };
        return fault(failure);
      }
      return fault(detail);
    }
  }

  function operate<T>(operation: FileSessionOp, callback: () => T, uncertain?: () => boolean): FileResult<T> {
    if (phase !== FileBackendPhase.Ready) {
      return fault(failure ?? fileSessionFault(operation, FileSessionErrorCode.SessionNotReady, "文件会话未就绪。"));
    }
    return result(operation, callback, uncertain);
  }

  function parent(path: FileSessionPath): Directory {
    let directory = inspectDirectory(root.path);
    if (!sameFile(directory.stats, root.stats)) {
      throw new FileBackendError(FileSessionErrorCode.RootIdentityMismatch, "运行目录对象发生变化。");
    }
    for (const name of path.parent) directory = inspectDirectory(win32.join(directory.path, name), root.stats.dev);
    return directory;
  }

  function requireWrite(allowed = writable): void {
    if (!allowed) throw new FileBackendError(FileSessionErrorCode.WriteNotAllowed, "当前会话或文件凭据只允许读取。");
  }

  function fileForId(id: number): FileEntry {
    const file = files.get(id);
    if (!file) throw new FileBackendError(FileSessionErrorCode.InvalidFileHandle, "文件编号不属于当前会话。");
    return file;
  }

  function requireFileCapacity(): void {
    if (files.size >= FILE_SESSION_LIMITS.files) {
      throw new FileBackendError(FileSessionErrorCode.ResourceExhausted, "已达到同时打开的文件上限。");
    }
  }

  function compressedEntry(name: string, volume: bigint): FileEntry {
    const entry = openFile(name, volume, FileOpenMode.Read);
    try { return { ...entry, compressed: new ZstdJournalFile(entry.fd, Number(entry.stats.size)) }; }
    catch (error) { closeSync(entry.fd); throw error; }
  }

  function segmentEntry(name: string, volume: bigint): FileEntry {
    try { return compressedEntry(name + ".zstd", volume); }
    catch (error) {
      try { return openFile(name, volume, FileOpenMode.Read); }
      catch (rawError) { throw fsCode(error) === "ENOENT" ? rawError : error; }
    }
  }

  function open(path: FileSessionPath, mode?: FileOpenMode, compressed = false): FileResult<number> {
    const operation = mode === undefined ? FileSessionOp.Create : FileSessionOp.Open;
    let created = false;
    return operate(operation, () => {
      if (mode === undefined || mode === FileOpenMode.Append) requireWrite();
      requireFileCapacity();
      const directory = parent(path);
      const name = win32.join(directory.path, path.name), volume = directory.stats.dev;
      const entry = compressed ? compressedEntry(name, volume) : mode === FileOpenMode.ReadSegment
        ? segmentEntry(name, volume) : openFile(name, volume, mode, () => { created = mode === undefined; });
      const id = nextId++;
      files.set(id, entry);
      return id;
    }, () => created);
  }

  function publishCreateOnly(paths: FilePublicationPaths): FileResult<void> {
    let uncertain = false;
    return operate(FileSessionOp.PublishCreateOnly, () => {
      requireWrite();
      requireFileCapacity();
      const directory = parent(paths.source);
      const source = win32.join(directory.path, paths.source.name), target = win32.join(directory.path, paths.target.name);
      const entry = openFile(source, directory.stats.dev, FileOpenMode.Read);
      try {
        if (paths.expected) verifySource(entry, paths.expected);
        requireSameFile(source, entry.stats);
        uncertain = true;
        try { linkSync(source, target); }
        catch (cause) {
          const errno = fsCode(cause);
          uncertain = errno === null;
          if (errno === "EEXIST") throw new FileBackendError(FileSessionErrorCode.TargetExists, "发布目标已存在。");
          throw cause;
        }
        requireSameFile(target, entry.stats);
        requireSameFile(source, entry.stats);
        unlinkSync(source);
      } finally {
        closeSync(entry.fd);
      }
    }, () => uncertain);
  }

  return {
    start(): FileResult<void> {
      if (phase !== FileBackendPhase.New) {
        return fault(fileSessionFault(FileSessionTechnicalOperation.Startup, FileSessionErrorCode.SessionNotReady, "文件会话已经启动或已关闭。"));
      }
      const started = result(FileSessionTechnicalOperation.Startup, () => { native = createRuntimeWin32Api(); root = openRoot(identity, native); });
      phase = started.status === FileStatus.Ok ? FileBackendPhase.Ready : FileBackendPhase.Closed;
      return started;
    },
    openExisting(path: FileSessionPath, mode: FileOpenMode): FileResult<number> { return open(path, mode); },
    openCompressed(path: FileSessionPath): FileResult<number> { return open(path, FileOpenMode.Read, true); },
    createExclusive(path: FileSessionPath): FileResult<number> { return open(path); },
    ensureDirectory(path: FileSessionPath): FileResult<void> {
      let created = false;
      return operate(FileSessionOp.EnsureDirectory, () => {
        requireWrite();
        const directory = parent(path);
        const target = win32.join(directory.path, path.name);
        try { mkdirSync(target); created = true; }
        catch (cause) { if (fsCode(cause) !== "EEXIST") throw cause; }
        inspectDirectory(target, directory.stats.dev);
      }, () => created);
    },
    appendFull(id: number, input: AppendInput): FileResult<{ start_offset: number; end_offset: number }> {
      let writing = false;
      return operate(FileSessionOp.Append, () => {
        const file = fileForId(id);
        requireWrite(file.writable);
        if (fstatSync(file.fd, { bigint: true }).size !== BigInt(input.expected_offset)) {
          throw new FileBackendError(FileSessionErrorCode.OffsetMismatch, "追加偏移与文件当前长度不符。");
        }
        writing = true;
        const end_offset = writeFull(file.fd, input);
        return { start_offset: input.expected_offset, end_offset };
      }, () => writing);
    },
    sync(id: number): FileResult<void> {
      let syncing = false;
      return operate(FileSessionOp.Sync, () => {
        const file = fileForId(id);
        requireWrite(file.writable);
        syncing = true;
        fsyncSync(file.fd);
      }, () => syncing);
    },
    read(id: number, input: ReadRange): FileResult<{ bytes: Uint8Array; eof: boolean }> {
      return operate(FileSessionOp.Read, () => {
        const file = fileForId(id);
        return file.compressed?.read(input.offset, input.max_bytes) ?? readFileRange(file.fd, input);
      });
    },
    close(id: number): FileResult<void> {
      let closing = false;
      return operate(FileSessionOp.Close, () => {
        const file = fileForId(id);
        closing = true;
        closeSync(file.fd);
        files.delete(id);
      }, () => closing);
    },
    shutdown(): FileResult<void> {
      if (failure) return fault(failure);
      return result(FileSessionOp.Shutdown, () => {
        for (const [id, file] of files) {
          closeSync(file.fd);
          files.delete(id);
        }
        phase = FileBackendPhase.Closed;
      }, () => true);
    },
    removeVerified(path: FileSessionPath, expected: PublicationSourceExpectation): FileResult<void> {
      return operate(FileSessionOp.RemoveVerified, () => {
        requireWrite();
        if (path.parent[0] === "artifacts") {
          try {
            const directory = parent(path);
            native.removeArtifact(win32.join(directory.path, path.name), expected, () => requireSameFile(parent(path).path, directory.stats));
          } catch (cause) {
            if (!["ENOENT", 2, 3].includes(fsCode(cause) ?? "")) throw cause;
          }
          return;
        }
        const directory = parent(path), name = win32.join(directory.path, path.name);
        let entry: FileEntry;
        try { entry = openFile(name, directory.stats.dev, FileOpenMode.Read); }
        catch (cause) { if (fsCode(cause) === "ENOENT") return; throw cause; }
        try {
          verifySource(entry, expected);
          requireSameFile(parent(path).path, directory.stats);
          requireSameFile(name, entry.stats);
          unlinkSync(name);
        } finally { closeSync(entry.fd); }
      });
    },
    replaceCredentials(candidateId: string, current: PublicationSourceExpectation, candidate: PublicationSourceExpectation): FileResult<void> {
      let replacing = false;
      return operate(FileSessionOp.ReplaceCredentials, () => {
        requireWrite();
        const path = FileSessionPath.parse(INITIAL_RUNTIME_PATHS.credentials), directory = parent(path);
        const target = win32.join(directory.path, path.name), source = win32.join(directory.path, `.access-${candidateId}.json`);
        const previous = verifiedFileStats(target, directory.stats.dev, current);
        const next = verifiedFileStats(source, directory.stats.dev, candidate);
        requireSameFile(parent(path).path, directory.stats);
        requireSameFile(target, previous);
        requireSameFile(source, next);
        replacing = true;
        replaceWindowsFile(target, source);
        requireSameFile(target, next);
        verifiedFileStats(target, directory.stats.dev, candidate);
      }, () => replacing);
    },
    publishCreateOnly,
    status: () => ({ invalidated: phase === FileBackendPhase.Invalidated, held_handles: files.size }),
  };
}
