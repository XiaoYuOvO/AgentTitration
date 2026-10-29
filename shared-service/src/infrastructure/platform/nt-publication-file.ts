import { NtPublicationFaultOperation } from "./native-file-errors.js";
export enum NtPublicationStatus {
  Completed = "completed",
  Fault = "fault",
  BackendInvalidated = "backend_invalidated",
}
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";
import { createNtPublicationNative } from "./nt-publication-native.js";
import { type NtPublicationAttempt, NtPublicationKind, type NtPublicationNative } from "./nt-publication-native.js";
import type { Win32Handle } from "./win32-runtime.js";

export type NtPublicationResult =
  | Readonly<{ status: NtPublicationStatus.Completed; ntstatus: number }>
  | Readonly<{ status: NtPublicationStatus.Fault; operation: NtPublicationFaultOperation; ntstatus: number | null; dos_code: number | null }>
  | Readonly<{ status: NtPublicationStatus.BackendInvalidated; reason: string; ntstatus: number | null }>;
type Invalidated = Extract<NtPublicationResult, { status: NtPublicationStatus.BackendInvalidated }>;
type PublicationCall = {
  source: Win32Handle; parent: Win32Handle; existing: Win32Handle | null; name: string; kind: NtPublicationKind; attempt: NtPublicationAttempt | null;
};
type BackendState = { native: NtPublicationNative; invalidated: Invalidated | null; calls: Set<PublicationCall> };
const retainedBackends = new Set<BackendState>();
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function createNtPublicationApi(native: NtPublicationNative = createNtPublicationNative()) {
  const state: BackendState = { native, invalidated: null, calls: new Set() };
  const invalidate = (reason: string, ntstatus: number | null): Invalidated => {
    state.invalidated = Object.freeze({ status: NtPublicationStatus.BackendInvalidated, reason, ntstatus });
    retainedBackends.add(state);
    return state.invalidated;
  };
  const run = (
    source: Win32Handle, parent: Win32Handle, name: string, kind: NtPublicationKind, existing: Win32Handle | null = null,
  ): NtPublicationResult => {
    if (state.invalidated !== null) return state.invalidated;
    if (normalizeRuntimePath(name).includes("/") || name.length * 2 + 2 > 65_535) throw new RuntimePathError();
    const call: PublicationCall = { source, parent, existing, name, kind, attempt: null };
    state.calls.add(call);
    try {
      call.attempt = native.allocate(source, parent, name, kind);
    } catch (cause) {
      return invalidate(`发布参数分配失败：${message(cause)}`, null);
    }
    let ntstatus: number;
    try {
      ntstatus = call.attempt.invoke();
    } catch (cause) {
      return invalidate(`NtSetInformationFile 调用失败：${message(cause)}`, null);
    }
    if (ntstatus === 0x103) return invalidate("NtSetInformationFile 返回 STATUS_PENDING。", ntstatus);
    if (!Number.isInteger(ntstatus) || ntstatus < -2_147_483_648 || ntstatus > 2_147_483_647) {
      return invalidate(`NtSetInformationFile 返回无效 NTSTATUS：${ntstatus}。`, null);
    }
    let result: NtPublicationResult;
    if (ntstatus < 0) {
      let dos_code: number | null = null;
      try { dos_code = native.dosError(ntstatus); } catch { /* 原始 NTSTATUS 已保留。 */ }
      result = { status: NtPublicationStatus.Fault, operation: NtPublicationFaultOperation.NtSetInformationFile, ntstatus, dos_code };
    } else {
      result = { status: NtPublicationStatus.Completed, ntstatus };
    }
    try {
      call.attempt.release();
      state.calls.delete(call);
      return result;
    } catch (cause) {
      return invalidate(`发布调用内存释放失败：${message(cause)}`, ntstatus);
    }
  };
  return {
    renameNoReplace(source: Win32Handle, parent: Win32Handle, name: string): NtPublicationResult {
      return run(source, parent, name, NtPublicationKind.RenameNoReplace);
    },
    linkNoReplace(existing: Win32Handle, parent: Win32Handle, backup_name: string): NtPublicationResult {
      return run(existing, parent, backup_name, NtPublicationKind.LinkNoReplace);
    },
    renameReplacePosix(source: Win32Handle, parent: Win32Handle, name: string, existing: Win32Handle): NtPublicationResult {
      return run(source, parent, name, NtPublicationKind.RenameReplacePosix, existing);
    },
    status(): Readonly<{ invalidated: boolean; retained_attempts: number }> {
      return { invalidated: state.invalidated !== null, retained_attempts: state.calls.size };
    },
  };
}
