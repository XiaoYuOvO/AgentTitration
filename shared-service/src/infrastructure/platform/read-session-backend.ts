import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import type { FileResult, PlatformFault } from "../../ports/platform.js";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { Win32Handle } from "./win32-runtime.js";
import { createFileReadWin32Api } from "./win32-file-read.js";
import { createFileWriteWin32Api } from "./win32-file-write.js";
import { createNtRelativeFileApi } from "./nt-relative-file.js";
import type { NtChildKind } from "./nt-relative-native.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";
import { READ_SESSION_LIMITS, readSessionFault } from "./read-session-protocol.js";

type AppendInput = Readonly<{ expected_offset: number; bytes: Uint8Array }>;
type FileEntry = { chain: Win32Handle[]; writable: boolean };
type BackendState = {
  phase: "new" | "ready" | "closed" | "invalidated";
  root: Win32Handle | null;
  chains: Map<number, FileEntry>;
  opening: Win32Handle[] | null;
  mutation: Readonly<{ operation: string; path?: string; file_id?: number; input?: AppendInput }> | null;
  failure: PlatformFault | null;
};
const retainedBackends = new Set<object>();
const ok = <T>(value: T): FileResult<T> => ({ status: "ok", value });
const fault = (error: PlatformFault): FileResult<never> => ({ status: "fault", error });
const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function createReadSessionBackend(identity: RuntimeDirectoryIdentity, writable = false) {
  const expected = { ...identity };
  const state: BackendState = { phase: "new", root: null, chains: new Map(), opening: null, mutation: null, failure: null };
  let runtime: ReturnType<typeof createRuntimeWin32Api> | undefined;
  let relative: ReturnType<typeof createNtRelativeFileApi> | undefined;
  let files: ReturnType<typeof createFileReadWin32Api> | undefined;
  let writes: ReturnType<typeof createFileWriteWin32Api> | undefined;
  let nextId = 1;
  const unavailable = (operation: string): FileResult<never> => fault(state.failure
    ?? readSessionFault(operation, "SESSION_NOT_READY", "文件后端尚未就绪或已经关闭。"));
  const isolate = (error: PlatformFault): FileResult<never> => {
    state.phase = "invalidated";
    state.failure = error;
    // Worker 失效时仍需保留根、所有目录链和原生调用现场。
    retainedBackends.add({ state, runtime, relative, files, writes });
    return fault(error);
  };
  const invalidate = (
    operation: string, message: string, platformCode: number | null = null,
    write_outcome: PlatformFault["write_outcome"] = "not_started",
  ): FileResult<never> => isolate({ ...readSessionFault(operation, "BACKEND_INVALIDATED", message, platformCode), write_outcome });
  const denied = (operation: string): FileResult<never> => fault(readSessionFault(operation, "WRITE_NOT_ALLOWED", "当前会话或文件凭据只允许读取。"));
  const fileForWrite = (file_id: number, operation: string): FileResult<FileEntry> => {
    if (state.phase !== "ready") return unavailable(operation);
    if (!writable) return denied(operation);
    const file = state.chains.get(file_id);
    if (file === undefined) return fault(readSessionFault(operation, "INVALID_FILE_HANDLE", "文件编号不属于当前会话。"));
    return file.writable ? ok(file) : denied(operation);
  };
  const nativeFault = (operation: string, cause: unknown): FileResult<never> => cause instanceof Win32CallError
    ? fault(readSessionFault(operation, "PLATFORM_ERROR", cause.message, cause.code))
    : invalidate(operation, errorMessage(cause));
  const closeChain = (chain: Win32Handle[], context: string): FileResult<void> => {
    try {
      while (chain.length > 0) {
        relative!.close(chain[chain.length - 1]!);
        chain.pop();
      }
      return ok(undefined);
    } catch (cause) {
      return invalidate("close", `${context}；句柄关闭失败：${errorMessage(cause)}`, cause instanceof Win32CallError ? cause.code : null);
    }
  };
  const status = () => {
    const native = relative?.status();
    return {
      invalidated: state.phase === "invalidated" || native?.invalidated === true,
      held_handles: (state.root === null ? 0 : 1) + (native?.held_handles ?? 0),
      retained_attempts: native?.retained_attempts ?? 0,
    };
  };
  const openFile = (path: string, kind: Exclude<NtChildKind, "directory">): FileResult<number> => {
    const operation = kind === "create_file" ? "createExclusive" : kind === "append_file" ? "openExisting" : "open";
    if (state.phase !== "ready") return unavailable(operation);
    if (kind !== "read_file" && !writable) return denied(operation);
    let segments: string[];
    try {
      segments = normalizeRuntimePath(path).split("/");
    } catch (cause) {
      if (cause instanceof RuntimePathError) return fault(readSessionFault(operation, cause.code, cause.message));
      return invalidate(operation, errorMessage(cause));
    }
    if (segments.length > READ_SESSION_LIMITS.path_segments || state.chains.size >= READ_SESSION_LIMITS.files
      || status().held_handles + segments.length > READ_SESSION_LIMITS.handles || !Number.isSafeInteger(nextId)) {
      return fault(readSessionFault(operation, "RESOURCE_EXHAUSTED", "文件会话资源已达上限。"));
    }
    const chain: Win32Handle[] = [];
    state.opening = chain;
    if (kind === "create_file") state.mutation = { operation, path };
    let parent = state.root!;
    for (let index = 0; index < segments.length; index++) {
      const creating = kind === "create_file" && index === segments.length - 1;
      try {
        const result = relative!.openChild(parent, segments[index]!, index === segments.length - 1 ? kind : "directory");
        if (result.status === "backend_invalidated") {
          return invalidate(operation, result.reason, result.ntstatus, creating ? "uncertain" : "not_started");
        }
        if (result.status === "fault") {
          const error = readSessionFault(result.operation, "PLATFORM_ERROR", `打开文件失败；DOS 错误码：${result.dos_code ?? "未知"}。`, result.ntstatus);
          if (creating && result.ntstatus !== null && result.ntstatus >= 0) return isolate({ ...error, write_outcome: "uncertain" });
          const cleanup = closeChain(chain, error.message);
          if (cleanup.status === "fault") return cleanup;
          state.opening = null;
          state.mutation = null;
          return fault(error);
        }
        chain.push(result.handle);
        parent = result.handle;
      } catch (cause) {
        if (!(cause instanceof RuntimePathError)) return invalidate(operation, errorMessage(cause), null, creating ? "uncertain" : "not_started");
        const cleanup = closeChain(chain, cause.message);
        if (cleanup.status === "fault") return cleanup;
        state.opening = null;
        state.mutation = null;
        return fault(readSessionFault(operation, cause.code, cause.message));
      }
    }
    const id = nextId++;
    state.chains.set(id, { chain, writable: kind !== "read_file" });
    state.opening = null;
    state.mutation = null;
    return ok(id);
  };
  return {
    start(): FileResult<void> {
      if (state.phase !== "new") return unavailable("start");
      try {
        runtime = createRuntimeWin32Api();
        relative = createNtRelativeFileApi();
        files = createFileReadWin32Api();
        if (writable) writes = createFileWriteWin32Api();
        state.root = runtime.openDirectory(expected.canonical_path);
        const actual = runtime.inspectDirectory(state.root);
        let error: PlatformFault | null = null;
        if (actual.identity.volume_id !== expected.volume_id || actual.identity.directory_file_id !== expected.directory_file_id) {
          error = readSessionFault("start", "ROOT_IDENTITY_MISMATCH", "根目录对象身份与持有凭据不匹配。");
        } else if (actual.filesystem !== "NTFS" || (actual.drive_type !== 2 && actual.drive_type !== 3)) {
          error = readSessionFault("start", "UNSUPPORTED_FILESYSTEM", "文件后端需要本机 NTFS。");
        }
        if (error !== null) {
          try {
            runtime.close(state.root);
            state.root = null;
          } catch (cleanup) {
            return invalidate("start", `${error.message}；根句柄关闭失败：${errorMessage(cleanup)}`);
          }
          state.phase = "closed";
          return fault(error);
        }
        state.phase = "ready";
        return ok(undefined);
      } catch (cause) {
        if (!(cause instanceof Win32CallError)) return invalidate("start", errorMessage(cause));
        if (state.root !== null) {
          try {
            runtime!.close(state.root);
            state.root = null;
          } catch (cleanup) {
            return invalidate("start", `${cause.message}；根句柄关闭失败：${errorMessage(cleanup)}`);
          }
        }
        state.phase = "closed";
        return nativeFault("start", cause);
      }
    },
    open(path: string): FileResult<number> {
      return openFile(path, "read_file");
    },
    createExclusive(path: string): FileResult<number> {
      return openFile(path, "create_file");
    },
    openExisting(path: string, mode: "read" | "append"): FileResult<number> {
      return openFile(path, mode === "append" ? "append_file" : "read_file");
    },
    appendFull(file_id: number, input: AppendInput): FileResult<Readonly<{ start_offset: number; end_offset: number }>> {
      const file = fileForWrite(file_id, "appendFull");
      if (file.status === "fault") return file;
      state.mutation = { operation: "appendFull", file_id, input };
      try {
        const result = writes!.appendFull(file.value.chain[file.value.chain.length - 1]!, input);
        if (result.status === "fault" && result.error.write_outcome === "uncertain") return isolate(result.error);
        state.mutation = null;
        return result;
      } catch (cause) {
        return invalidate("appendFull", errorMessage(cause), null, "uncertain");
      }
    },
    sync(file_id: number): FileResult<void> {
      const file = fileForWrite(file_id, "sync");
      if (file.status === "fault") return file;
      state.mutation = { operation: "sync", file_id };
      try {
        const result = writes!.sync(file.value.chain[file.value.chain.length - 1]!);
        if (result.status === "fault") return isolate({ ...result.error, write_outcome: "uncertain" });
        state.mutation = null;
        return result;
      } catch (cause) {
        return invalidate("sync", errorMessage(cause), null, "uncertain");
      }
    },
    read(file_id: number, input: Readonly<{ offset: number; max_bytes: number }>): FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>> {
      if (state.phase !== "ready") return unavailable("read");
      const file = state.chains.get(file_id);
      if (file === undefined) return fault(readSessionFault("read", "INVALID_FILE_HANDLE", "文件编号不属于当前会话。"));
      const { chain } = file;
      if (input.max_bytes > READ_SESSION_LIMITS.read_bytes) return fault(readSessionFault("read", "RESOURCE_EXHAUSTED", "单次读取不得超过 1 MiB。"));
      try {
        const result = files!.read(chain[chain.length - 1]!, input);
        return ok({ bytes: new Uint8Array(result.bytes), eof: result.eof });
      } catch (cause) {
        return nativeFault("read", cause);
      }
    },
    close(file_id: number): FileResult<void> {
      if (state.phase !== "ready") return unavailable("close");
      const file = state.chains.get(file_id);
      if (file === undefined) return fault(readSessionFault("close", "INVALID_FILE_HANDLE", "文件编号不属于当前会话。"));
      const result = closeChain(file.chain, "关闭文件");
      if (result.status === "ok") state.chains.delete(file_id);
      return result;
    },
    shutdown(): FileResult<void> {
      if (state.phase === "invalidated") return unavailable("shutdown");
      if (state.phase === "closed") return ok(undefined);
      for (const [id, file] of state.chains) {
        const result = closeChain(file.chain, "结束文件会话");
        if (result.status === "fault") return result;
        state.chains.delete(id);
      }
      if (state.root !== null) {
        try {
          runtime!.close(state.root);
          state.root = null;
        } catch (cause) {
          return invalidate("shutdown", `根句柄关闭失败：${errorMessage(cause)}`, cause instanceof Win32CallError ? cause.code : null);
        }
      }
      state.phase = "closed";
      return ok(undefined);
    },
    status,
  };
}
