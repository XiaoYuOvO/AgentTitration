import { Win32Operation } from "./native-file-errors.js";
export enum RuntimeLeaseState {
  Active = "active",
  Releasing = "releasing",
  Invalidated = "invalidated",
}
export enum FileSessionStatus {
  Registered = "registered",
  IdentityMismatch = "identity_mismatch",
  SessionActive = "session_active",
  Unavailable = "unavailable",
  Closed = "closed",
  Invalidated = "invalidated",
}
import { win32 } from "node:path";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../ports/platform.js";
import type { AcquireRuntimeResult, RuntimeLease, RuntimeOwnershipPort } from "../../ports/platform.js";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { RuntimeWin32Api, Win32Handle } from "./win32-runtime.js";

export type RuntimeFileSession = Readonly<{ id: symbol }>;
export type FileSessionRegistration =
  | Readonly<{ status: FileSessionStatus.Registered; session: RuntimeFileSession }>
  | Readonly<{ status: FileSessionStatus.IdentityMismatch | FileSessionStatus.SessionActive | FileSessionStatus.Unavailable; message: string }>;
export type FileSessionUpdate = Readonly<{
  status: FileSessionStatus.Closed | FileSessionStatus.Invalidated | FileSessionStatus.IdentityMismatch; message: string | null;
}>;
type HeldRuntime = {
  lease: RuntimeLease;
  handles: Win32Handle[];
  directory: Win32Handle;
  state: RuntimeLeaseState;
  file_session: RuntimeFileSession | null;
};
const sameIdentity = (first: RuntimeDirectoryIdentity, second: RuntimeDirectoryIdentity): boolean =>
  first.canonical_path === second.canonical_path && first.volume_id === second.volume_id
  && first.directory_file_id === second.directory_file_id;

function acquireFailure(cause: unknown): Exclude<AcquireRuntimeResult, { status: RuntimeAcquireStatus.Owned }> {
  if (!(cause instanceof Win32CallError)) return { status: RuntimeAcquireStatus.PlatformError, message: "运行目录平台调用失败。", platform_code: null };
  const status = cause.code === 32 || cause.code === 33 ? RuntimeAcquireStatus.Occupied
    : cause.code === 5 ? RuntimeAcquireStatus.AccessDenied
      : cause.code === 2 || cause.code === 3 ? RuntimeAcquireStatus.NotFound
        : cause.code === 50 ? RuntimeAcquireStatus.UnsupportedFilesystem : RuntimeAcquireStatus.PlatformError;
  return { status, message: cause.message, platform_code: cause.code };
}

export class WindowsRuntimeOwnership implements RuntimeOwnershipPort {
  #api: RuntimeWin32Api | undefined;
  #held = new Map<symbol, HeldRuntime>();

  constructor(api?: RuntimeWin32Api) {
    this.#api = api;
  }

  async acquire(runtime: string, expected?: RuntimeDirectoryIdentity): Promise<AcquireRuntimeResult> {
    const handles: Win32Handle[] = [];
    try {
      if (runtime.length === 0 || runtime.includes("\0")) throw new Win32CallError(Win32Operation.RuntimePath, 123);
      const api = this.#api ??= createRuntimeWin32Api();
      const directory = api.openDirectory(win32.toNamespacedPath(win32.resolve(runtime)));
      handles.push(directory);
      const inspected = api.inspectDirectory(directory);
      if (inspected.filesystem !== "NTFS" || (inspected.drive_type !== 2 && inspected.drive_type !== 3)) {
        throw new Win32CallError(Win32Operation.LocalNtfsRequired, 50);
      }
      const identity = Object.freeze({ ...inspected.identity });
      if (expected && (identity.volume_id !== expected.volume_id || identity.directory_file_id !== expected.directory_file_id)) {
        throw new Win32CallError(Win32Operation.RuntimePath, 4390);
      }
      const locksPath = win32.join(identity.canonical_path, "locks");
      api.ensureDirectory(locksPath);
      const locksDirectory = api.openDirectoryNoFollow(locksPath);
      handles.push(locksDirectory);
      const locks = api.inspectDirectory(locksDirectory);
      if (locks.identity.volume_id !== identity.volume_id) {
        throw new Win32CallError(Win32Operation.LocksDirectoryIdentity, 4390);
      }
      handles.push(api.openLock(win32.join(locks.identity.canonical_path, "service.lock")));
      const lease: RuntimeLease = Object.freeze({ id: Symbol("runtime-lease"), identity });
      this.#held.set(lease.id, { lease, handles, directory, state: RuntimeLeaseState.Active, file_session: null });
      return { status: RuntimeAcquireStatus.Owned, lease };
    } catch (cause) {
      let cleanupFailed = false;
      for (const handle of handles.reverse()) {
        try {
          this.#api!.close(handle);
        } catch {
          cleanupFailed = true;
        }
      }
      return cleanupFailed
        ? { status: RuntimeAcquireStatus.PlatformError, message: "获取运行目录失败，且句柄释放失败。", platform_code: null }
        : acquireFailure(cause);
    }
  }

  #findHeld(lease: RuntimeLease): HeldRuntime | undefined {
    const held = this.#held.get(lease.id);
    return held?.lease === lease ? held : undefined;
  }

  registerFileSession(lease: RuntimeLease): FileSessionRegistration {
    const held = this.#findHeld(lease);
    if (held === undefined) return { status: FileSessionStatus.IdentityMismatch, message: "运行目录持有凭据不匹配。" };
    if (held.state !== RuntimeLeaseState.Active) return { status: FileSessionStatus.Unavailable, message: "运行目录凭据已进入释放或失效状态。" };
    if (held.file_session !== null) return { status: FileSessionStatus.SessionActive, message: "运行目录已有文件会话。" };
    const session: RuntimeFileSession = Object.freeze({ id: Symbol("runtime-file-session") });
    held.file_session = session;
    return { status: FileSessionStatus.Registered, session };
  }

  closeFileSession(lease: RuntimeLease, session: RuntimeFileSession): FileSessionUpdate {
    const held = this.#findHeld(lease);
    if (held === undefined || held.file_session !== session) {
      return { status: FileSessionStatus.IdentityMismatch, message: "文件会话凭据不匹配。" };
    }
    if (held.state === RuntimeLeaseState.Invalidated) return { status: FileSessionStatus.Invalidated, message: "文件会话已失效，目录持有凭据须保留。" };
    held.file_session = null;
    return { status: FileSessionStatus.Closed, message: null };
  }

  invalidateFileSession(lease: RuntimeLease, session: RuntimeFileSession): FileSessionUpdate {
    const held = this.#findHeld(lease);
    if (held === undefined || held.file_session !== session) {
      return { status: FileSessionStatus.IdentityMismatch, message: "文件会话凭据不匹配。" };
    }
    held.state = RuntimeLeaseState.Invalidated;
    return { status: FileSessionStatus.Invalidated, message: null };
  }

  async release(lease: RuntimeLease): Promise<Readonly<{
    status: RuntimeReleaseStatus; message: string | null;
  }>> {
    const held = this.#findHeld(lease);
    if (held === undefined) return { status: RuntimeReleaseStatus.IdentityMismatch, message: "运行目录持有凭据不匹配。" };
    if (held.state === RuntimeLeaseState.Invalidated || held.file_session !== null) {
      return { status: RuntimeReleaseStatus.PlatformError, message: "文件会话尚未正常关闭，目录句柄须保留。" };
    }
    try {
      const api = this.#api!;
      if (!sameIdentity(api.inspectDirectory(held.directory).identity, held.lease.identity)) {
        return { status: RuntimeReleaseStatus.IdentityMismatch, message: "当前目录身份与持有身份不匹配。" };
      }
      // 关闭过程可能只完成一部分，原凭据随后只能重试释放。
      held.state = RuntimeLeaseState.Releasing;
      while (held.handles.length > 0) {
        api.close(held.handles[held.handles.length - 1]!);
        held.handles.pop();
      }
      this.#held.delete(lease.id);
      return { status: RuntimeReleaseStatus.Released, message: null };
    } catch {
      return { status: RuntimeReleaseStatus.PlatformError, message: "运行目录句柄释放失败。" };
    }
  }
}
