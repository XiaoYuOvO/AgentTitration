import { FileBackendOperation, Win32Operation } from "./native-file-errors.js";
import type { ReadSessionFaultOperation } from "./read-session-protocol.js";
import { ReadSessionErrorCode, ReadSessionOp } from "./read-session-protocol.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus, FileOpenMode } from "../../ports/platform.js";
import { NtRelativeOpenStatus } from "./nt-relative-file.js";
import type { NtRelativeOpenResult } from "./nt-relative-file.js";
export enum ReadBackendPhase {
  New = "new",
  Ready = "ready",
  Closed = "closed",
  Invalidated = "invalidated",
}
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import type { CreateOnlyPublicationInput, FileResult, PlatformFault } from "../../ports/platform.js";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { Win32Handle } from "./win32-runtime.js";
import { createFileReadWin32Api } from "./win32-file-read.js";
import { createFileWriteWin32Api } from "./win32-file-write.js";
import { createNtRelativeFileApi } from "./nt-relative-file.js";
import { createNtPublicationApi, NtPublicationStatus } from "./nt-publication-file.js";
import type { NtPublicationResult } from "./nt-publication-file.js";
import { normalizeCreateOnlyPaths } from "./create-only-publication.js";
import { verifyPublicationSource } from "./publication-source-verification.js";
import { NtChildKind } from "./nt-relative-native.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";
import { READ_SESSION_LIMITS, readSessionFault } from "./read-session-protocol.js";

type AppendInput = Readonly<{ expected_offset: number; bytes: Uint8Array }>;
type FileEntry = { chain: Win32Handle[]; writable: boolean };
type BackendMutation =
  | Readonly<{ operation: FileBackendOperation.CreateExclusive; path: string }>
  | Readonly<{ operation: ReadSessionOp.EnsureDirectory; path: string }>
  | Readonly<{ operation: FileBackendOperation.AppendFull; file_id: number; input: AppendInput }>
  | Readonly<{ operation: ReadSessionOp.Sync; file_id: number }>
  | Readonly<{ operation: ReadSessionOp.PublishCreateOnly; file_id: number; source_path: string; target_path: string }>;
type BackendState = {
  phase: ReadBackendPhase;
  root: Win32Handle | null;
  chains: Map<number, FileEntry>;
  opening: Win32Handle[] | null;
  mutation: BackendMutation | null;
  failure: PlatformFault | null;
};
const retainedBackends = new Set<object>();
const sourceReadCallFailures = new Set<Win32Operation>([Win32Operation.GetFileSizeEx, Win32Operation.SetFilePointerEx, Win32Operation.ReadFile]);
const ok = <T>(value: T): FileResult<T> => ({ status: FileStatus.Ok, value });
const fault = (error: PlatformFault): FileResult<never> => ({ status: FileStatus.Fault, error });
const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function createReadSessionBackend(identity: RuntimeDirectoryIdentity, writable = false) {
  const expected = { ...identity };
  const state: BackendState = { phase: ReadBackendPhase.New, root: null, chains: new Map(), opening: null, mutation: null, failure: null };
  let runtime: ReturnType<typeof createRuntimeWin32Api> | undefined;
  let relative: ReturnType<typeof createNtRelativeFileApi> | undefined;
  let files: ReturnType<typeof createFileReadWin32Api> | undefined;
  let writes: ReturnType<typeof createFileWriteWin32Api> | undefined;
  let publications: ReturnType<typeof createNtPublicationApi> | undefined;
  let nextId = 1;
  const unavailable = (operation: ReadSessionFaultOperation): FileResult<never> => fault(state.failure
    ?? readSessionFault(operation, ReadSessionErrorCode.SessionNotReady, "文件后端尚未就绪或已经关闭。"));
  const isolate = (error: PlatformFault): FileResult<never> => {
    state.phase = ReadBackendPhase.Invalidated;
    state.failure = error;
    // Worker 失效时仍需保留根、所有目录链和原生调用现场。
    retainedBackends.add({ state, runtime, relative, files, writes, publications });
    return fault(error);
  };
  const invalidate = (
    operation: ReadSessionFaultOperation, message: string, platformCode: number | null = null,
    write_outcome: PlatformFault["write_outcome"] = WriteOutcome.NotStarted,
  ): FileResult<never> => isolate({ ...readSessionFault(operation, ReadSessionErrorCode.BackendInvalidated, message, platformCode), write_outcome });
  const denied = (operation: ReadSessionFaultOperation): FileResult<never> => fault(readSessionFault(operation, ReadSessionErrorCode.WriteNotAllowed, "当前会话或文件凭据只允许读取。"));
  const fileForWrite = (file_id: number, operation: FileBackendOperation.AppendFull | ReadSessionOp.Sync): FileResult<FileEntry> => {
    if (state.phase !== ReadBackendPhase.Ready) return unavailable(operation);
    if (!writable) return denied(operation);
    const file = state.chains.get(file_id);
    if (file === undefined) return fault(readSessionFault(operation, ReadSessionErrorCode.InvalidFileHandle, "文件编号不属于当前会话。"));
    return file.writable ? ok(file) : denied(operation);
  };
  const nativeFault = (operation: ReadSessionFaultOperation, cause: unknown): FileResult<never> => cause instanceof Win32CallError
    ? fault(readSessionFault(operation, ReadSessionErrorCode.PlatformError, cause.message, cause.code))
    : invalidate(operation, errorMessage(cause));
  const closeChain = (chain: Win32Handle[], context: string, write_outcome = WriteOutcome.NotStarted): FileResult<void> => {
    try {
      while (chain.length > 0) {
        relative!.close(chain[chain.length - 1]!);
        chain.pop();
      }
      return ok(undefined);
    } catch (cause) {
      return invalidate(ReadSessionOp.Close, `${context}；句柄关闭失败：${errorMessage(cause)}`, cause instanceof Win32CallError ? cause.code : null, write_outcome);
    }
  };
  const status = () => {
    const native = relative?.status() ?? { invalidated: false, held_handles: 0, retained_attempts: 0 };
    const publication = publications?.status() ?? { invalidated: false, retained_attempts: 0 };
    return {
      invalidated: state.phase === ReadBackendPhase.Invalidated || native.invalidated || publication.invalidated,
      held_handles: (state.root === null ? 0 : 1) + native.held_handles,
      retained_attempts: native.retained_attempts + publication.retained_attempts,
    };
  };
  type FileKind = NtChildKind.ReadFile | NtChildKind.CreateFile | NtChildKind.AppendFile | NtChildKind.PublicationFile | NtChildKind.EnsureDirectory;
  const openOperations = {
    [NtChildKind.ReadFile]: ReadSessionOp.Open,
    [NtChildKind.CreateFile]: FileBackendOperation.CreateExclusive,
    [NtChildKind.EnsureDirectory]: ReadSessionOp.EnsureDirectory,
    [NtChildKind.AppendFile]: FileBackendOperation.OpenExisting,
    [NtChildKind.PublicationFile]: ReadSessionOp.PublishCreateOnly,
  } satisfies Record<FileKind, ReadSessionFaultOperation>;
  const clearOpening = (): void => {
    state.opening = null;
    state.mutation = null;
  };
  const failOpening = (chain: Win32Handle[], error: PlatformFault): FileResult<never> => {
    const cleanup = closeChain(chain, error.message);
    if (cleanup.status === FileStatus.Fault) return cleanup;
    clearOpening();
    return fault(error);
  };
  const preparePath = (path: string, operation: ReadSessionFaultOperation): FileResult<string[]> => {
    try {
      return ok(normalizeRuntimePath(path).split("/"));
    } catch (cause) {
      if (cause instanceof RuntimePathError) return fault(readSessionFault(operation, ReadSessionErrorCode.InvalidRuntimePath, cause.message));
      return invalidate(operation, errorMessage(cause));
    }
  };
  const checkOpenQuota = (segments: string[], operation: ReadSessionFaultOperation, reserved_handles = 0): FileResult<void> => {
    if (segments.length > READ_SESSION_LIMITS.path_segments || state.chains.size >= READ_SESSION_LIMITS.files
      || status().held_handles + segments.length + reserved_handles > READ_SESSION_LIMITS.handles || !Number.isSafeInteger(nextId)) {
      return fault(readSessionFault(operation, ReadSessionErrorCode.ResourceExhausted, "文件会话资源已达上限。"));
    }
    return ok(undefined);
  };
  const handleOpenFault = (
    result: Extract<NtRelativeOpenResult, { status: NtRelativeOpenStatus.Fault }>,
    creating: boolean, chain: Win32Handle[],
  ): FileResult<never> => {
    const error = readSessionFault(result.operation, ReadSessionErrorCode.PlatformError, `打开文件失败；DOS 错误码：${result.dos_code ?? "未知"}。`, result.ntstatus);
    if (creating && result.ntstatus !== null && result.ntstatus >= 0) return isolate({ ...error, write_outcome: WriteOutcome.Uncertain });
    return failOpening(chain, error);
  };
  const openSegment = (
    parent: Win32Handle, name: string, kind: NtChildKind, chain: Win32Handle[], operation: ReadSessionFaultOperation,
  ): FileResult<Win32Handle> => {
    const creating = kind === NtChildKind.CreateFile || kind === NtChildKind.EnsureDirectory;
    try {
      const result = relative!.openChild(parent, name, kind);
      if (result.status === NtRelativeOpenStatus.BackendInvalidated) {
        return invalidate(operation, result.reason, result.ntstatus, creating ? WriteOutcome.Uncertain : WriteOutcome.NotStarted);
      }
      if (result.status === NtRelativeOpenStatus.Fault) return handleOpenFault(result, creating, chain);
      chain.push(result.handle);
      return ok(result.handle);
    } catch (cause) {
      if (!(cause instanceof RuntimePathError)) return invalidate(operation, errorMessage(cause), null, creating ? WriteOutcome.Uncertain : WriteOutcome.NotStarted);
      return failOpening(chain, readSessionFault(operation, ReadSessionErrorCode.InvalidRuntimePath, cause.message));
    }
  };
  const walkPath = (segments: string[], kind: FileKind, operation: ReadSessionFaultOperation, chain: Win32Handle[]): FileResult<void> => {
    let parent = state.root!;
    for (let index = 0; index < segments.length; index++) {
      const opened = openSegment(parent, segments[index]!, index === segments.length - 1 ? kind : NtChildKind.Directory, chain, operation);
      if (opened.status === FileStatus.Fault) return opened;
      parent = opened.value;
    }
    return ok(undefined);
  };
  const registerOpened = (chain: Win32Handle[], kind: FileKind): FileResult<number> => {
    const id = nextId++;
    state.chains.set(id, { chain, writable: kind === NtChildKind.AppendFile || kind === NtChildKind.CreateFile });
    clearOpening();
    return ok(id);
  };
  const openFile = (path: string, kind: FileKind): FileResult<number> => {
    const operation = openOperations[kind];
    if (state.phase !== ReadBackendPhase.Ready) return unavailable(operation);
    if (kind !== NtChildKind.ReadFile && !writable) return denied(operation);
    const prepared = preparePath(path, operation);
    if (prepared.status === FileStatus.Fault) return prepared;
    const quota = checkOpenQuota(prepared.value, operation, kind === NtChildKind.PublicationFile ? 1 : 0);
    if (quota.status === FileStatus.Fault) return quota;
    const chain: Win32Handle[] = [];
    state.opening = chain;
    if (kind === NtChildKind.CreateFile) state.mutation = { operation: FileBackendOperation.CreateExclusive, path };
    if (kind === NtChildKind.EnsureDirectory) state.mutation = { operation: ReadSessionOp.EnsureDirectory, path };
    const walked = walkPath(prepared.value, kind, operation, chain);
    if (walked.status === FileStatus.Fault) return walked;
    return registerOpened(chain, kind);
  };
  const checkPublicationTarget = (parent: Win32Handle, name: string): FileResult<void> => {
    const probe: Win32Handle[] = [];
    state.opening = probe;
    const result = relative!.openChild(parent, name, NtChildKind.PublicationTarget);
    if (result.status === NtRelativeOpenStatus.BackendInvalidated) return invalidate(ReadSessionOp.PublishCreateOnly, result.reason, result.ntstatus);
    if (result.status === NtRelativeOpenStatus.Opened) {
      probe.push(result.handle);
      const closed = closeChain(probe, "检查首次发布目标");
      if (closed.status === FileStatus.Fault) return closed;
      state.opening = null;
      return fault(readSessionFault(ReadSessionOp.PublishCreateOnly, ReadSessionErrorCode.TargetExists, "首次发布目标已经存在。"));
    }
    state.opening = null;
    if (result.ntstatus === -1073741772) return ok(undefined);
    return fault(readSessionFault(ReadSessionOp.PublishCreateOnly, ReadSessionErrorCode.PlatformError,
      `目标检查失败；NTSTATUS：${result.ntstatus ?? "未知"}；DOS：${result.dos_code ?? "未知"}。`, result.ntstatus));
  };
  const publicationOutcome = (result: NtPublicationResult): FileResult<void> => {
    if (result.status === NtPublicationStatus.Completed) return ok(undefined);
    if (result.status === NtPublicationStatus.BackendInvalidated) return invalidate(ReadSessionOp.PublishCreateOnly, result.reason, result.ntstatus, WriteOutcome.Uncertain);
    const error = readSessionFault(ReadSessionOp.PublishCreateOnly, ReadSessionErrorCode.PlatformError,
      `首次发布失败；NTSTATUS：${result.ntstatus ?? "未知"}；DOS：${result.dos_code ?? "未知"}。`, result.ntstatus);
    return result.ntstatus === -1073741771 ? fault(error) : isolate({ ...error, write_outcome: WriteOutcome.Uncertain });
  };
  const finishPublication = (file_id: number, result: FileResult<void>): FileResult<void> => {
    if (state.phase === ReadBackendPhase.Invalidated) return result;
    const outcome = result.status === FileStatus.Ok ? WriteOutcome.Uncertain : result.error.write_outcome;
    const context = result.status === FileStatus.Ok ? "完成首次发布" : result.error.message;
    const closed = closeChain(state.chains.get(file_id)!.chain, context, outcome);
    if (closed.status === FileStatus.Fault) return closed;
    state.chains.delete(file_id);
    state.mutation = null;
    return result;
  };
  const publishOpened = (file_id: number, paths: ReturnType<typeof normalizeCreateOnlyPaths>): FileResult<void> => {
    const chain = state.chains.get(file_id)!.chain, parent = chain.at(-2) ?? state.root!;
    if (paths.expected_source) {
      try {
        if (!verifyPublicationSource(files!, chain.at(-1)!, paths.expected_source)) {
          return finishPublication(file_id, fault(readSessionFault(ReadSessionOp.PublishCreateOnly,
            ReadSessionErrorCode.SourceContentMismatch, "源文件内容与本次发布依据不符。")));
        }
      } catch (cause) {
        if (cause instanceof Win32CallError && sourceReadCallFailures.has(cause.operation)) {
          return finishPublication(file_id, nativeFault(ReadSessionOp.PublishCreateOnly, cause));
        }
        return invalidate(ReadSessionOp.PublishCreateOnly, errorMessage(cause), cause instanceof Win32CallError ? cause.code : null);
      }
    }
    try {
      const target = checkPublicationTarget(parent, paths.target_name);
      if (target.status === FileStatus.Fault) return finishPublication(file_id, target);
      state.mutation = { operation: ReadSessionOp.PublishCreateOnly, file_id, source_path: paths.source_path, target_path: paths.target_path };
      return finishPublication(file_id, publicationOutcome(publications!.renameNoReplace(chain.at(-1)!, parent, paths.target_name)));
    } catch (cause) {
      return invalidate(ReadSessionOp.PublishCreateOnly, errorMessage(cause), null, WriteOutcome.Uncertain);
    }
  };
  return {
    start(): FileResult<void> {
      if (state.phase !== ReadBackendPhase.New) return unavailable(FileBackendOperation.Start);
      try {
        runtime = createRuntimeWin32Api();
        relative = createNtRelativeFileApi();
        files = createFileReadWin32Api();
        if (writable) {
          writes = createFileWriteWin32Api();
          publications = createNtPublicationApi();
        }
        state.root = runtime.openDirectory(expected.canonical_path);
        const actual = runtime.inspectDirectory(state.root);
        let error: PlatformFault | null = null;
        if (actual.identity.volume_id !== expected.volume_id || actual.identity.directory_file_id !== expected.directory_file_id) {
          error = readSessionFault(FileBackendOperation.Start, ReadSessionErrorCode.RootIdentityMismatch, "根目录对象身份与持有凭据不匹配。");
        } else if (actual.filesystem !== "NTFS" || (actual.drive_type !== 2 && actual.drive_type !== 3)) {
          error = readSessionFault(FileBackendOperation.Start, ReadSessionErrorCode.UnsupportedFilesystem, "文件后端需要本机 NTFS。");
        }
        if (error !== null) {
          try {
            runtime.close(state.root);
            state.root = null;
          } catch (cleanup) {
            return invalidate(FileBackendOperation.Start, `${error.message}；根句柄关闭失败：${errorMessage(cleanup)}`);
          }
          state.phase = ReadBackendPhase.Closed;
          return fault(error);
        }
        state.phase = ReadBackendPhase.Ready;
        return ok(undefined);
      } catch (cause) {
        if (!(cause instanceof Win32CallError)) return invalidate(FileBackendOperation.Start, errorMessage(cause));
        if (state.root !== null) {
          try {
            runtime!.close(state.root);
            state.root = null;
          } catch (cleanup) {
            return invalidate(FileBackendOperation.Start, `${cause.message}；根句柄关闭失败：${errorMessage(cleanup)}`);
          }
        }
        state.phase = ReadBackendPhase.Closed;
        return nativeFault(FileBackendOperation.Start, cause);
      }
    },
    open(path: string): FileResult<number> {
      return openFile(path, NtChildKind.ReadFile);
    },
    createExclusive(path: string): FileResult<number> {
      return openFile(path, NtChildKind.CreateFile);
    },
    ensureDirectory(path: string): FileResult<void> {
      const opened = openFile(path, NtChildKind.EnsureDirectory);
      if (opened.status === FileStatus.Fault) return opened;
      state.mutation = { operation: ReadSessionOp.EnsureDirectory, path };
      const closed = closeChain(state.chains.get(opened.value)!.chain, "准备目录", WriteOutcome.Uncertain);
      if (closed.status === FileStatus.Fault) return closed;
      state.chains.delete(opened.value);
      state.mutation = null;
      return ok(undefined);
    },
    openExisting(path: string, mode: FileOpenMode): FileResult<number> {
      return openFile(path, mode === FileOpenMode.Append ? NtChildKind.AppendFile : NtChildKind.ReadFile);
    },
    appendFull(file_id: number, input: AppendInput): FileResult<Readonly<{ start_offset: number; end_offset: number }>> {
      const file = fileForWrite(file_id, FileBackendOperation.AppendFull);
      if (file.status === FileStatus.Fault) return file;
      state.mutation = { operation: FileBackendOperation.AppendFull, file_id, input };
      try {
        const result = writes!.appendFull(file.value.chain[file.value.chain.length - 1]!, input);
        if (result.status === FileStatus.Fault && result.error.write_outcome === WriteOutcome.Uncertain) return isolate(result.error);
        state.mutation = null;
        return result;
      } catch (cause) {
        return invalidate(FileBackendOperation.AppendFull, errorMessage(cause), null, WriteOutcome.Uncertain);
      }
    },
    sync(file_id: number): FileResult<void> {
      const file = fileForWrite(file_id, ReadSessionOp.Sync);
      if (file.status === FileStatus.Fault) return file;
      state.mutation = { operation: ReadSessionOp.Sync, file_id };
      try {
        const result = writes!.sync(file.value.chain[file.value.chain.length - 1]!);
        if (result.status === FileStatus.Fault) return isolate({ ...result.error, write_outcome: WriteOutcome.Uncertain });
        state.mutation = null;
        return result;
      } catch (cause) {
        return invalidate(ReadSessionOp.Sync, errorMessage(cause), null, WriteOutcome.Uncertain);
      }
    },
    publishCreateOnly(input: CreateOnlyPublicationInput): FileResult<void> {
      if (state.phase !== ReadBackendPhase.Ready) return unavailable(ReadSessionOp.PublishCreateOnly);
      if (!writable) return denied(ReadSessionOp.PublishCreateOnly);
      let paths: ReturnType<typeof normalizeCreateOnlyPaths>;
      try { paths = normalizeCreateOnlyPaths(input); }
      catch { return fault(readSessionFault(ReadSessionOp.PublishCreateOnly, ReadSessionErrorCode.InvalidPublicationPaths, "首次发布需要同目录中的两个不同名称。")); }
      const opened = openFile(paths.source_path, NtChildKind.PublicationFile);
      return opened.status === FileStatus.Fault ? opened : publishOpened(opened.value, paths);
    },
    read(file_id: number, input: Readonly<{ offset: number; max_bytes: number }>): FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>> {
      if (state.phase !== ReadBackendPhase.Ready) return unavailable(ReadSessionOp.Read);
      const file = state.chains.get(file_id);
      if (file === undefined) return fault(readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.InvalidFileHandle, "文件编号不属于当前会话。"));
      const { chain } = file;
      if (input.max_bytes > READ_SESSION_LIMITS.read_bytes) return fault(readSessionFault(ReadSessionOp.Read, ReadSessionErrorCode.ResourceExhausted, "单次读取不得超过 1 MiB。"));
      try {
        const result = files!.read(chain[chain.length - 1]!, input);
        return ok({ bytes: new Uint8Array(result.bytes), eof: result.eof });
      } catch (cause) {
        return nativeFault(ReadSessionOp.Read, cause);
      }
    },
    close(file_id: number): FileResult<void> {
      if (state.phase !== ReadBackendPhase.Ready) return unavailable(ReadSessionOp.Close);
      const file = state.chains.get(file_id);
      if (file === undefined) return fault(readSessionFault(ReadSessionOp.Close, ReadSessionErrorCode.InvalidFileHandle, "文件编号不属于当前会话。"));
      const result = closeChain(file.chain, "关闭文件");
      if (result.status === FileStatus.Ok) state.chains.delete(file_id);
      return result;
    },
    shutdown(): FileResult<void> {
      if (state.phase === ReadBackendPhase.Invalidated) return unavailable(ReadSessionOp.Shutdown);
      if (state.phase === ReadBackendPhase.Closed) return ok(undefined);
      for (const [id, file] of state.chains) {
        const result = closeChain(file.chain, "结束文件会话");
        if (result.status === FileStatus.Fault) return result;
        state.chains.delete(id);
      }
      if (state.root !== null) {
        try {
          runtime!.close(state.root);
          state.root = null;
        } catch (cause) {
          return invalidate(ReadSessionOp.Shutdown, `根句柄关闭失败：${errorMessage(cause)}`, cause instanceof Win32CallError ? cause.code : null);
        }
      }
      state.phase = ReadBackendPhase.Closed;
      return ok(undefined);
    },
    status,
  };
}
