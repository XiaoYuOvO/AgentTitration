import { Win32Operation } from "../../src/infrastructure/platform/native-file-errors.js";
import { NtChildKind } from "../../src/infrastructure/platform/nt-relative-native.js";
import { NtRelativeOpenStatus } from "../../src/infrastructure/platform/nt-relative-file.js";
import { describe, expect, it, vi } from "vitest";
import { createNtRelativeFileApi } from "../../src/infrastructure/platform/nt-relative-file.js";
import type { NtRelativeAttempt, NtRelativeNative } from "../../src/infrastructure/platform/nt-relative-native.js";
import { RuntimePathError } from "../../src/infrastructure/platform/runtime-path.js";
import { Win32CallError } from "../../src/infrastructure/platform/win32-runtime.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";

function backend() {
  const parent: Win32Handle = { value: 16n };
  const child: Win32Handle = { value: 32n };
  const attempt = {
    invoke: vi.fn(() => 0), handle: vi.fn((): Win32Handle => child), release: vi.fn((): void => {}),
  } satisfies NtRelativeAttempt;
  const native = {
    allocate: vi.fn((_parent: Win32Handle, _name: string, _kind: NtChildKind): NtRelativeAttempt => attempt),
    attributes: vi.fn((_handle: Win32Handle) => ({ directory: false, reparse_point: false })),
    close: vi.fn((_handle: Win32Handle): void => {}),
    dosError: vi.fn((_status: number) => 2),
  } satisfies NtRelativeNative;
  return { parent, child, attempt, native, api: createNtRelativeFileApi(native) };
}

describe("父句柄相对打开的登记与隔离", () => {
  it("成功句柄先登记再检查属性，关闭只接受原对象", () => {
    const { api, native, parent, child, attempt } = backend();
    native.attributes.mockImplementation(() => {
      expect(api.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 1 });
      return { directory: false, reparse_point: false };
    });
    expect(api.openChild(parent, "日志.JSON", NtChildKind.ReadFile)).toEqual({ status: "opened", handle: child, ntstatus: 0 });
    expect(native.allocate).toHaveBeenCalledWith(parent, "日志.JSON", "read_file");
    expect(attempt.release).toHaveBeenCalledTimes(1);
    expect(api.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    expect(() => api.close({ ...child })).toThrowError(expect.objectContaining({ code: 6 }));
    expect(() => createNtRelativeFileApi(native).close(child)).toThrowError(expect.objectContaining({ code: 6 }));
    expect(native.close).not.toHaveBeenCalled();
    api.close(child);
    expect(native.close).toHaveBeenCalledExactlyOnceWith(child);
    expect(api.status().held_handles).toBe(0);
    expect(() => api.close(child)).toThrowError(expect.objectContaining({ code: 6 }));
  });

  it.each(["", ".", "..", "a/b", "a\\b", "/a", "C:a", "a:stream", "a\0b", "a.", "a ", "CON.txt", "COM¹"])("非法单段 %j 在分配前拒绝", (name) => {
    const { api, native, parent } = backend();
    expect(() => api.openChild(parent, name, NtChildKind.ReadFile)).toThrowError(RuntimePathError);
    expect(native.allocate).not.toHaveBeenCalled();
  });

  it("UTF-16 长度上界在分配前检查，允许最大可编码名称", () => {
    const { api, native, parent, child } = backend();
    expect(() => api.openChild(parent, "a".repeat(32_767), NtChildKind.ReadFile)).toThrowError(RuntimePathError);
    expect(() => api.openChild(parent, "😀".repeat(16_384), NtChildKind.ReadFile)).toThrowError(RuntimePathError);
    expect(native.allocate).not.toHaveBeenCalled();
    const name = "a".repeat(32_766);
    expect(api.openChild(parent, name, NtChildKind.ReadFile).status).toBe("opened");
    expect(native.allocate).toHaveBeenCalledWith(parent, name, "read_file");
    api.close(child);
  });

  it("分配失败返回普通故障，后端可继续使用", () => {
    const { api, native, parent, child } = backend();
    native.allocate.mockImplementationOnce(() => { throw new Error("allocation failed"); });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toEqual({ status: "fault", operation: "Allocate", ntstatus: null, dos_code: null });
    expect(api.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile).status).toBe("opened");
    api.close(child);
  });

  it.each([[-1_073_741_772, 2], [-1_073_741_790, 5]] as const)("负的 NTSTATUS %i 保留原值和诊断码 %i", (status, code) => {
    const { api, native, parent, attempt } = backend();
    attempt.invoke.mockReturnValue(status);
    native.dosError.mockReturnValue(code);
    expect(api.openChild(parent, "missing", NtChildKind.ReadFile)).toEqual({ status: "fault", operation: "NtCreateFile", ntstatus: status, dos_code: code });
    expect(native.dosError).toHaveBeenCalledWith(status);
    expect(attempt.handle).not.toHaveBeenCalled();
    expect(attempt.release).toHaveBeenCalledTimes(1);
    expect(native.attributes).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();
    expect(api.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
  });

  it("诊断转换失败仍保留原始 NTSTATUS", () => {
    const { api, native, parent, attempt } = backend();
    attempt.invoke.mockReturnValue(-1);
    native.dosError.mockImplementation(() => { throw new Error("conversion failed"); });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toEqual({ status: "fault", operation: "NtCreateFile", ntstatus: -1, dos_code: null });
    expect(attempt.release).toHaveBeenCalledTimes(1);
  });

  it.each([NtChildKind.Directory, NtChildKind.EnsureDirectory])("目录种类%s和非零成功返回码保持原值", kind => {
    const { api, native, parent, child, attempt } = backend();
    attempt.invoke.mockReturnValue(1);
    native.attributes.mockReturnValue({ directory: true, reparse_point: false });
    expect(api.openChild(parent, "directory", kind)).toEqual({ status: "opened", handle: child, ntstatus: 1 });
    expect(native.dosError).not.toHaveBeenCalled();
    api.close(child);
  });

  it.each([
    [{ directory: false, reparse_point: true }, NtChildKind.ReadFile, "RejectReparsePoint", 4390],
    [{ directory: true, reparse_point: false }, NtChildKind.ReadFile, "RejectEntryKind", 267],
    [{ directory: false, reparse_point: false }, NtChildKind.Directory, "RejectEntryKind", 267],
    [{ directory: false, reparse_point: false }, NtChildKind.EnsureDirectory, "RejectEntryKind", 267],
    [{ directory: true, reparse_point: true }, NtChildKind.EnsureDirectory, "RejectReparsePoint", 4390],
  ] as const)("拒绝条目 %j 后清理，后端继续可用", (attributes, kind, operation, code) => {
    const { api, native, parent, child, attempt } = backend();
    native.attributes.mockReturnValue({ ...attributes });
    expect(api.openChild(parent, "entry", kind)).toEqual({ status: "fault", operation, ntstatus: 0, dos_code: code });
    expect(native.close).toHaveBeenCalledExactlyOnceWith(child);
    expect(attempt.release).toHaveBeenCalledTimes(1);
    expect(api.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
  });

  it("属性失败且关闭成功时保留平台错误码", () => {
    const { api, native, parent, child, attempt } = backend();
    native.attributes.mockImplementation(() => { throw new Win32CallError(Win32Operation.GetFileInformationByHandleEx, 5); });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toEqual({ status: "fault", operation: "Attributes", ntstatus: 0, dos_code: 5 });
    expect(native.close).toHaveBeenCalledWith(child);
    expect(attempt.release).toHaveBeenCalledTimes(1);
  });

  it.each(["reparse", "kind", "attributes"] as const)("%s 拒绝后的关闭失败保留两项依据并隔离", (failure) => {
    const { api, native, parent, child, attempt } = backend();
    if (failure === "attributes") native.attributes.mockImplementation(() => { throw new Error("attribute evidence"); });
    else native.attributes.mockReturnValue({ directory: failure === "kind", reparse_point: failure === "reparse" });
    native.close.mockImplementation(() => { throw new Error("close evidence"); });
    const result = api.openChild(parent, "file", NtChildKind.ReadFile);
    expect(result).toMatchObject({ status: "backend_invalidated", ntstatus: 0 });
    if (result.status !== NtRelativeOpenStatus.BackendInvalidated) throw new Error("后端应已失效。");
    expect(result.reason).toContain(failure === "attributes" ? "attribute evidence" : failure === "kind" ? "条目类型不匹配" : "条目为重解析点");
    expect(result.reason).toContain("close evidence");
    expect(api.status()).toEqual({ invalidated: true, held_handles: 1, retained_attempts: 1 });
    expect(attempt.release).not.toHaveBeenCalled();
    expect(() => api.close(child)).toThrowError();
    expect(native.close).toHaveBeenCalledTimes(1);
  });

  it("手动关闭失败保留登记并抛原错误，随后可重试", () => {
    const { api, native, parent, child } = backend();
    api.openChild(parent, "file", NtChildKind.ReadFile);
    const error = new Win32CallError(Win32Operation.CloseHandle, 6);
    native.close.mockImplementationOnce(() => { throw error; });
    expect(() => api.close(child)).toThrow(error);
    expect(api.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    api.close(child);
    expect(api.status().held_handles).toBe(0);
  });

  it.each([NtChildKind.ReadFile, NtChildKind.EnsureDirectory])("%s pending 不解码句柄，迟到完成与后续调用均不能释放或复活", async kind => {
    const { api, native, parent, attempt, child } = backend();
    const memory = { released: false, status: 0x103 };
    attempt.invoke.mockImplementation(() => memory.status);
    attempt.release.mockImplementation(() => { memory.released = true; });
    const first = api.openChild(parent, "file", kind);
    expect(first).toMatchObject({ status: "backend_invalidated", ntstatus: 0x103 });
    expect(api.status()).toEqual({ invalidated: true, held_handles: 0, retained_attempts: 1 });
    await Promise.resolve().then(() => {
      expect(memory.released).toBe(false);
      memory.status = 0;
      attempt.handle.mockReturnValue(child);
    });
    expect(api.openChild(parent, "late", NtChildKind.ReadFile)).toBe(first);
    expect(attempt.handle).not.toHaveBeenCalled();
    expect(attempt.release).not.toHaveBeenCalled();
    expect(native.dosError).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();
    expect(() => api.close(child)).toThrowError();
    expect(native.allocate).toHaveBeenCalledTimes(1);
  });

  it("新调用 pending 后保留此前已打开的句柄", () => {
    const { api, native, parent, child } = backend();
    expect(api.openChild(parent, "first", NtChildKind.ReadFile).status).toBe("opened");
    const pending = { invoke: vi.fn(() => 0x103), handle: vi.fn(() => ({ value: 48n })), release: vi.fn() };
    native.allocate.mockReturnValueOnce(pending);
    expect(api.openChild(parent, "second", NtChildKind.ReadFile)).toMatchObject({ status: "backend_invalidated", ntstatus: 0x103 });
    expect(api.status()).toEqual({ invalidated: true, held_handles: 1, retained_attempts: 1 });
    expect(() => api.close(child)).toThrowError();
    expect(pending.release).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();
  });

  it.each(["invoke", "handle"] as const)("%s 抛错时隔离并保留调用内存", (phase) => {
    const { api, native, parent, attempt } = backend();
    attempt[phase].mockImplementation(() => { throw new Error("native evidence"); });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toMatchObject({ status: "backend_invalidated", ntstatus: phase === "invoke" ? null : 0 });
    expect(api.status()).toEqual({ invalidated: true, held_handles: 0, retained_attempts: 1 });
    expect(attempt.release).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();
  });

  it.each([null, 0, -1, 0n, -1n, 0xffffffffffffffffn])("成功返回坏句柄 %s 时隔离", (value) => {
    const { api, native, parent, attempt } = backend();
    attempt.handle.mockReturnValue({ value });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toMatchObject({ status: "backend_invalidated", ntstatus: 0 });
    expect(attempt.release).not.toHaveBeenCalled();
    expect(native.attributes).not.toHaveBeenCalled();
    expect(native.close).not.toHaveBeenCalled();
  });

  it.each([NaN, Infinity, -Infinity, 0.5, 2_147_483_648, -2_147_483_649])("无效 NTSTATUS %s 仅作为文本证据保留", (status) => {
    const { api, native, parent, attempt } = backend();
    attempt.invoke.mockReturnValue(status);
    const result = api.openChild(parent, "file", NtChildKind.ReadFile);
    expect(result).toMatchObject({ status: "backend_invalidated", ntstatus: null });
    if (result.status !== NtRelativeOpenStatus.BackendInvalidated) throw new Error("后端应已失效。");
    expect(result.reason).toContain(String(status));
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(attempt.handle).not.toHaveBeenCalled();
    expect(attempt.release).not.toHaveBeenCalled();
    expect(native.dosError).not.toHaveBeenCalled();
  });

  it("调用内存释放失败也隔离，保留已登记句柄", () => {
    const { api, native, parent, attempt, child } = backend();
    attempt.release.mockImplementation(() => { throw new Error("free evidence"); });
    expect(api.openChild(parent, "file", NtChildKind.ReadFile)).toMatchObject({ status: "backend_invalidated", ntstatus: 0 });
    expect(api.status()).toEqual({ invalidated: true, held_handles: 1, retained_attempts: 1 });
    expect(() => api.close(child)).toThrowError();
    expect(native.close).not.toHaveBeenCalled();
  });
});
