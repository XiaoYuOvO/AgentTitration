import { beforeEach, describe, expect, it, vi } from "vitest";
import { FileStatus } from "../../src/ports/platform.js";
import { Win32Operation } from "../../src/infrastructure/platform/native-file-errors.js";
import { Win32CallError } from "../../src/infrastructure/platform/win32-runtime.js";
import { createReadSessionBackend } from "../../src/infrastructure/platform/read-session-backend.js";

const native = vi.hoisted(() => ({ root: { value: 1n }, source: { value: 2n }, closeRoot: vi.fn(), closeSource: vi.fn(), read: vi.fn(), rename: vi.fn(), held: 0 }));
vi.mock("../../src/infrastructure/platform/win32-runtime.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/win32-runtime.js")>();
  return { ...original, createRuntimeWin32Api: () => ({ openDirectory: () => native.root,
    inspectDirectory: () => ({ identity: { canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" }, filesystem: "NTFS", drive_type: 3 }),
    close: native.closeRoot }) };
});
vi.mock("../../src/infrastructure/platform/nt-relative-file.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/nt-relative-file.js")>();
  return { ...original, createNtRelativeFileApi: () => ({
    openChild: () => { native.held++; return { status: "opened", handle: native.source, ntstatus: 0 }; },
    close: () => { native.held--; native.closeSource(); },
    status: () => ({ invalidated: false, held_handles: native.held, retained_attempts: 0 }),
  }) };
});
vi.mock("../../src/infrastructure/platform/win32-file-read.js", () => ({ createFileReadWin32Api: () => ({ read: native.read }) }));
vi.mock("../../src/infrastructure/platform/win32-file-write.js", () => ({ createFileWriteWin32Api: () => ({}) }));
vi.mock("../../src/infrastructure/platform/nt-publication-file.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/infrastructure/platform/nt-publication-file.js")>();
  return { ...original, createNtPublicationApi: () => ({ renameNoReplace: native.rename, status: () => ({ invalidated: false, retained_attempts: 0 }) }) };
});
beforeEach(() => { native.held = 0; native.read.mockReset(); native.closeRoot.mockClear(); native.closeSource.mockClear(); native.rename.mockClear(); });
function backend() {
  const api = createReadSessionBackend({ canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" }, true);
  expect(api.start().status).toBe(FileStatus.Ok);
  return api;
}
const publication = { source_path: "source", target_path: "target", expected_source: { byte_length: 1, sha256: "0".repeat(64) } };
describe("源核对故障分类", () => {
  it("异常原生读取计数冻结会话并保留源及根句柄", () => {
    const api = backend();
    native.read.mockImplementation(() => { throw new Win32CallError(Win32Operation.ReadFileCount, 13); });
    expect(api.publishCreateOnly(publication)).toMatchObject({ status: "fault", error: { code: "BACKEND_INVALIDATED", platform_code: 13, write_outcome: "not_started" } });
    expect(api.status()).toEqual({ invalidated: true, held_handles: 2, retained_attempts: 0 });
    expect(native.rename).not.toHaveBeenCalled();
    expect(native.closeSource).not.toHaveBeenCalled(); expect(native.closeRoot).not.toHaveBeenCalled();
    expect(api.shutdown().status).toBe(FileStatus.Fault);
    expect(native.closeSource).not.toHaveBeenCalled(); expect(native.closeRoot).not.toHaveBeenCalled();
  });
  it("已知读取调用失败关闭源句柄并允许正常排空", () => {
    const api = backend();
    native.read.mockImplementation(() => { throw new Win32CallError(Win32Operation.ReadFile, 5); });
    expect(api.publishCreateOnly(publication)).toMatchObject({ status: "fault", error: { code: "PLATFORM_ERROR", platform_code: 5, write_outcome: "not_started" } });
    expect(api.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    expect(native.rename).not.toHaveBeenCalled(); expect(native.closeSource).toHaveBeenCalledTimes(1);
    expect(api.shutdown().status).toBe(FileStatus.Ok);
    expect(native.closeRoot).toHaveBeenCalledTimes(1);
  });
});
