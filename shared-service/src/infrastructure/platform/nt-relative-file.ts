import { NtRelativeFaultOperation, Win32Operation } from "./native-file-errors.js";
export enum NtRelativeOpenStatus {
  Opened = "opened",
  Fault = "fault",
  BackendInvalidated = "backend_invalidated",
}
import koffi from "koffi";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";
import { createNtRelativeNative } from "./nt-relative-native.js";
import { NtChildKind, type NtRelativeAttempt, type NtRelativeNative } from "./nt-relative-native.js";
import { Win32CallError } from "./win32-runtime.js";
import type { Win32Handle } from "./win32-runtime.js";

export type NtRelativeOpenResult =
  | Readonly<{ status: NtRelativeOpenStatus.Opened; handle: Win32Handle; ntstatus: number }>
  | Readonly<{ status: NtRelativeOpenStatus.Fault; operation: NtRelativeFaultOperation; ntstatus: number | null; dos_code: number | null }>
  | Readonly<{ status: NtRelativeOpenStatus.BackendInvalidated; reason: string; ntstatus: number | null }>;
type Invalidated = Extract<NtRelativeOpenResult, { status: NtRelativeOpenStatus.BackendInvalidated }>;
type BackendState = {
  native: NtRelativeNative;
  invalidated: Invalidated | null;
  handles: Map<Win32Handle, Win32Handle>;
  attempts: Set<NtRelativeAttempt>;
  parents: Set<Win32Handle>;
};
// 隔离现场必须独立于调用方的适配器引用，直到整个进程退出。
const retainedBackends = new Set<BackendState>();
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
const dosCode = (cause: unknown): number | null => cause instanceof Win32CallError ? cause.code : null;

function validHandle(handle: Win32Handle): boolean {
  const value = handle.value;
  if (value === null || value === undefined) return false;
  const address = typeof value === "bigint" ? value : typeof value === "number" ? BigInt(value) : koffi.address(value);
  return address > 0n && address < 0xffffffffffffffffn;
}

export function createNtRelativeFileApi(native: NtRelativeNative = createNtRelativeNative()) {
  const state: BackendState = { native, invalidated: null, handles: new Map(), attempts: new Set(), parents: new Set() };
  const invalidate = (reason: string, ntstatus: number | null, parent: Win32Handle): Invalidated => {
    state.parents.add(parent);
    state.invalidated = Object.freeze({ status: NtRelativeOpenStatus.BackendInvalidated, reason, ntstatus });
    retainedBackends.add(state);
    return state.invalidated;
  };
  return {
    openChild(parent: Win32Handle, single_name: string, kind: NtChildKind): NtRelativeOpenResult {
      if (state.invalidated !== null) return state.invalidated;
      if (normalizeRuntimePath(single_name).includes("/") || single_name.length * 2 + 2 > 65_535) throw new RuntimePathError();
      let attempt: NtRelativeAttempt;
      try {
        attempt = native.allocate(parent, single_name, kind);
      } catch (cause) {
        return { status: NtRelativeOpenStatus.Fault, operation: NtRelativeFaultOperation.Allocate, ntstatus: null, dos_code: dosCode(cause) };
      }
      state.attempts.add(attempt);
      let ntstatus: number;
      try {
        ntstatus = attempt.invoke();
      } catch (cause) {
        return invalidate(`NtCreateFile 调用失败：${message(cause)}`, null, parent);
      }
      if (ntstatus === 0x103) return invalidate("NtCreateFile 返回 STATUS_PENDING。", ntstatus, parent);
      if (!Number.isInteger(ntstatus) || ntstatus < -2_147_483_648 || ntstatus > 2_147_483_647) {
        return invalidate(`NtCreateFile 返回无效 NTSTATUS：${ntstatus}。`, null, parent);
      }
      const finish = (result: NtRelativeOpenResult): NtRelativeOpenResult => {
        try {
          attempt.release();
          state.attempts.delete(attempt);
          return result;
        } catch (cause) {
          return invalidate(`调用内存释放失败：${message(cause)}`, ntstatus, parent);
        }
      };
      if (ntstatus < 0) {
        let code: number | null = null;
        try { code = native.dosError(ntstatus); } catch { /* 原始 NTSTATUS 已保留。 */ }
        return finish({ status: NtRelativeOpenStatus.Fault, operation: NtRelativeFaultOperation.NtCreateFile, ntstatus, dos_code: code });
      }
      let handle: Win32Handle;
      try {
        handle = attempt.handle();
        if (!validHandle(handle)) return invalidate("NtCreateFile 同步成功但返回无效句柄。", ntstatus, parent);
      } catch (cause) {
        return invalidate(`NtCreateFile 句柄解码失败：${message(cause)}`, ntstatus, parent);
      }
      state.handles.set(handle, parent);
      let fault: Extract<NtRelativeOpenResult, { status: NtRelativeOpenStatus.Fault }> | undefined;
      let evidence = "";
      try {
        const attributes = native.attributes(handle);
        if (attributes.reparse_point) {
          fault = { status: NtRelativeOpenStatus.Fault, operation: NtRelativeFaultOperation.RejectReparsePoint, ntstatus, dos_code: 4390 };
          evidence = "条目为重解析点";
        } else if (attributes.directory !== (kind === NtChildKind.Directory || kind === NtChildKind.EnsureDirectory)) {
          fault = { status: NtRelativeOpenStatus.Fault, operation: NtRelativeFaultOperation.RejectEntryKind, ntstatus, dos_code: 267 };
          evidence = "条目类型不匹配";
        }
      } catch (cause) {
        fault = { status: NtRelativeOpenStatus.Fault, operation: NtRelativeFaultOperation.Attributes, ntstatus, dos_code: dosCode(cause) };
        evidence = `属性查询失败：${message(cause)}`;
      }
      if (fault !== undefined) {
        try {
          native.close(handle);
          state.handles.delete(handle);
        } catch (cause) {
          return invalidate(`${evidence}；句柄清理失败：${message(cause)}`, ntstatus, parent);
        }
        return finish(fault);
      }
      return finish({ status: NtRelativeOpenStatus.Opened, handle, ntstatus });
    },
    close(handle: Win32Handle): void {
      if (state.invalidated !== null) throw new Error(state.invalidated.reason);
      if (!state.handles.has(handle)) throw new Win32CallError(Win32Operation.RelativeHandleIdentity, 6);
      native.close(handle);
      state.handles.delete(handle);
    },
    status(): Readonly<{ invalidated: boolean; held_handles: number; retained_attempts: number }> {
      return { invalidated: state.invalidated !== null, held_handles: state.handles.size, retained_attempts: state.attempts.size };
    },
  };
}
