import { win32 } from "node:path";
import type { RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import type { AcquireRuntimeResult, RuntimeLease, RuntimeOwnershipPort } from "../../ports/platform.js";
import { createRuntimeWin32Api, Win32CallError } from "./win32-runtime.js";
import type { RuntimeWin32Api, Win32Handle } from "./win32-runtime.js";

type HeldRuntime = { lease: RuntimeLease; handles: Win32Handle[]; directory: Win32Handle };
const sameIdentity = (first: RuntimeDirectoryIdentity, second: RuntimeDirectoryIdentity): boolean =>
  first.canonical_path === second.canonical_path && first.volume_id === second.volume_id
  && first.directory_file_id === second.directory_file_id;

function acquireFailure(cause: unknown): Exclude<AcquireRuntimeResult, { status: "owned" }> {
  if (!(cause instanceof Win32CallError)) return { status: "platform_error", message: "运行目录平台调用失败。", platform_code: null };
  const status = cause.code === 32 || cause.code === 33 ? "occupied"
    : cause.code === 5 ? "access_denied"
      : cause.code === 2 || cause.code === 3 ? "not_found"
        : cause.code === 50 ? "unsupported_filesystem" : "platform_error";
  return { status, message: cause.message, platform_code: cause.code };
}

export class WindowsRuntimeOwnership implements RuntimeOwnershipPort {
  #api: RuntimeWin32Api | undefined;
  #held = new Map<symbol, HeldRuntime>();

  constructor(api?: RuntimeWin32Api) {
    this.#api = api;
  }

  async acquire(runtime: string): Promise<AcquireRuntimeResult> {
    const handles: Win32Handle[] = [];
    try {
      if (runtime.length === 0 || runtime.includes("\0")) throw new Win32CallError("RuntimePath", 123);
      const api = this.#api ??= createRuntimeWin32Api();
      const directory = api.openDirectory(win32.toNamespacedPath(win32.resolve(runtime)));
      handles.push(directory);
      const inspected = api.inspectDirectory(directory);
      if (inspected.filesystem !== "NTFS" || (inspected.drive_type !== 2 && inspected.drive_type !== 3)) {
        throw new Win32CallError("LocalNtfsRequired", 50);
      }
      const identity = Object.freeze({ ...inspected.identity });
      const locksPath = win32.join(identity.canonical_path, "locks");
      api.ensureDirectory(locksPath);
      const locksDirectory = api.openLocksDirectory(locksPath);
      handles.push(locksDirectory);
      const locks = api.inspectDirectory(locksDirectory);
      if (locks.identity.volume_id !== identity.volume_id) {
        throw new Win32CallError("LocksDirectoryIdentity", 4390);
      }
      handles.push(api.openLock(win32.join(locks.identity.canonical_path, "service.lock")));
      const lease: RuntimeLease = Object.freeze({ id: Symbol("runtime-lease"), identity });
      this.#held.set(lease.id, { lease, handles, directory });
      return { status: "owned", lease };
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
        ? { status: "platform_error", message: "获取运行目录失败，且句柄释放失败。", platform_code: null }
        : acquireFailure(cause);
    }
  }

  async release(lease: RuntimeLease): Promise<Readonly<{
    status: "released" | "identity_mismatch" | "platform_error"; message: string | null;
  }>> {
    const held = this.#held.get(lease.id);
    if (held === undefined || held.lease !== lease) return { status: "identity_mismatch", message: "运行目录持有凭据不匹配。" };
    try {
      const api = this.#api!;
      if (!sameIdentity(api.inspectDirectory(held.directory).identity, held.lease.identity)) {
        return { status: "identity_mismatch", message: "当前目录身份与持有身份不匹配。" };
      }
      while (held.handles.length > 0) {
        api.close(held.handles[held.handles.length - 1]!);
        held.handles.pop();
      }
      this.#held.delete(lease.id);
      return { status: "released", message: null };
    } catch {
      return { status: "platform_error", message: "运行目录句柄释放失败。" };
    }
  }
}
