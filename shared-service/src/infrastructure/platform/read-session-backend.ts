import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import type { FileResult, PlatformFault } from "../../ports/platform.js";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { Win32Handle } from "./win32-runtime.js";
import { createFileReadWin32Api } from "./win32-file-read.js";
import { createNtRelativeFileApi } from "./nt-relative-file.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";
import { READ_SESSION_LIMITS, readSessionFault } from "./read-session-protocol.js";

type BackendState = {
  phase: "new" | "ready" | "closed" | "invalidated";
  root: Win32Handle | null;
  chains: Map<number, Win32Handle[]>;
  opening: Win32Handle[] | null;
  failure: PlatformFault | null;
};
const retainedBackends = new Set<object>();
const ok = <T>(value: T): FileResult<T> => ({ status: "ok", value });
const fault = (error: PlatformFault): FileResult<never> => ({ status: "fault", error });
const errorMessage = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function createReadSessionBackend(identity: RuntimeDirectoryIdentity) {
  const expected = { ...identity };
  const state: BackendState = { phase: "new", root: null, chains: new Map(), opening: null, failure: null };
  let runtime: ReturnType<typeof createRuntimeWin32Api> | undefined;
  let relative: ReturnType<typeof createNtRelativeFileApi> | undefined;
  let files: ReturnType<typeof createFileReadWin32Api> | undefined;
  let nextId = 1;
  const unavailable = (operation: string): FileResult<never> => fault(state.failure
    ?? readSessionFault(operation, "SESSION_NOT_READY", "只读文件后端尚未就绪或已经关闭。"));
  const invalidate = (operation: string, message: string, platformCode: number | null = null): FileResult<never> => {
    state.phase = "invalidated";
    state.failure = readSessionFault(operation, "BACKEND_INVALIDATED", message, platformCode);
    // Worker 失效时仍需保留根、所有目录链和原生调用现场。
    retainedBackends.add({ state, runtime, relative, files });
    return fault(state.failure);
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
  return {
    start(): FileResult<void> {
      if (state.phase !== "new") return unavailable("start");
      try {
        runtime = createRuntimeWin32Api();
        relative = createNtRelativeFileApi();
        files = createFileReadWin32Api();
        state.root = runtime.openDirectory(expected.canonical_path);
        const actual = runtime.inspectDirectory(state.root);
        let error: PlatformFault | null = null;
        if (actual.identity.volume_id !== expected.volume_id || actual.identity.directory_file_id !== expected.directory_file_id) {
          error = readSessionFault("start", "ROOT_IDENTITY_MISMATCH", "根目录对象身份与持有凭据不匹配。");
        } else if (actual.filesystem !== "NTFS" || (actual.drive_type !== 2 && actual.drive_type !== 3)) {
          error = readSessionFault("start", "UNSUPPORTED_FILESYSTEM", "只读文件后端需要本机 NTFS。");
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
      if (state.phase !== "ready") return unavailable("open");
      let segments: string[];
      try {
        segments = normalizeRuntimePath(path).split("/");
      } catch (cause) {
        if (cause instanceof RuntimePathError) return fault(readSessionFault("open", cause.code, cause.message));
        return invalidate("open", errorMessage(cause));
      }
      if (segments.length > READ_SESSION_LIMITS.path_segments || state.chains.size >= READ_SESSION_LIMITS.files
        || status().held_handles + segments.length > READ_SESSION_LIMITS.handles || !Number.isSafeInteger(nextId)) {
        return fault(readSessionFault("open", "RESOURCE_EXHAUSTED", "只读文件会话资源已达上限。"));
      }
      const chain: Win32Handle[] = [];
      state.opening = chain;
      let parent = state.root!;
      for (let index = 0; index < segments.length; index++) {
        try {
          const result = relative!.openChild(parent, segments[index]!, index === segments.length - 1 ? "read_file" : "directory");
          if (result.status === "backend_invalidated") return invalidate("open", result.reason, result.ntstatus);
          if (result.status === "fault") {
            const error = readSessionFault(result.operation, "PLATFORM_ERROR", `打开文件失败；DOS 错误码：${result.dos_code ?? "未知"}。`, result.ntstatus);
            const cleanup = closeChain(chain, error.message);
            if (cleanup.status === "fault") return cleanup;
            state.opening = null;
            return fault(error);
          }
          chain.push(result.handle);
          parent = result.handle;
        } catch (cause) {
          if (!(cause instanceof RuntimePathError)) return invalidate("open", errorMessage(cause));
          const cleanup = closeChain(chain, cause.message);
          if (cleanup.status === "fault") return cleanup;
          state.opening = null;
          return fault(readSessionFault("open", cause.code, cause.message));
        }
      }
      const id = nextId++;
      state.chains.set(id, chain);
      state.opening = null;
      return ok(id);
    },
    read(file_id: number, input: Readonly<{ offset: number; max_bytes: number }>): FileResult<Readonly<{ bytes: Uint8Array; eof: boolean }>> {
      if (state.phase !== "ready") return unavailable("read");
      const chain = state.chains.get(file_id);
      if (chain === undefined) return fault(readSessionFault("read", "INVALID_FILE_HANDLE", "文件编号不属于当前会话。"));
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
      const chain = state.chains.get(file_id);
      if (chain === undefined) return fault(readSessionFault("close", "INVALID_FILE_HANDLE", "文件编号不属于当前会话。"));
      const result = closeChain(chain, "关闭文件");
      if (result.status === "ok") state.chains.delete(file_id);
      return result;
    },
    shutdown(): FileResult<void> {
      if (state.phase === "invalidated") return unavailable("shutdown");
      if (state.phase === "closed") return ok(undefined);
      for (const [id, chain] of state.chains) {
        const result = closeChain(chain, "结束文件会话");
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
