import { Win32ApiCall, Win32ValidationErrorCode } from "../../src/infrastructure/platform/native-file-errors.js";
import { RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { FileSessionStatus } from "../../src/infrastructure/platform/runtime-ownership.js";
import { win32 } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { Win32CallError } from "../../src/infrastructure/platform/win32-runtime.js";
import type { DirectoryInspection, RuntimeWin32Api, Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";

function backend() {
  const directory: Win32Handle = { value: Symbol("directory") };
  const locks: Win32Handle = { value: Symbol("locks") };
  const lock: Win32Handle = { value: Symbol("lock") };
  const inspection: DirectoryInspection = {
    identity: { canonical_path: "\\\\?\\C:\\runtime", volume_id: "volume", directory_file_id: "directory" },
    filesystem: "NTFS", drive_type: 3,
  };
  const api = {
    openDirectory: vi.fn((_path: string) => directory),
    openDirectoryNoFollow: vi.fn((_path: string) => locks),
    inspectDirectory: vi.fn((handle: Win32Handle): DirectoryInspection => handle === directory ? inspection : {
      ...inspection,
      identity: { ...inspection.identity, canonical_path: win32.join(inspection.identity.canonical_path, "locks"), directory_file_id: "locks" },
    }),
    ensureDirectory: vi.fn((_path: string): void => {}),
    openLock: vi.fn((_path: string) => lock),
    close: vi.fn((_handle: Win32Handle): void => {}),
  } satisfies RuntimeWin32Api;
  return { api, inspection, directory, locks, lock };
}

describe("运行目录持有凭据", () => {
  it("保留全部句柄，并仅接受同一适配器发出的原 lease", async () => {
    const { api, directory, locks, lock } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    expect(api.close).not.toHaveBeenCalled();
    expect(api.openLock).toHaveBeenCalledWith("\\\\?\\C:\\runtime\\locks\\service.lock");
    expect(Object.isFrozen(acquired.lease)).toBe(true);
    expect(Object.isFrozen(acquired.lease.identity)).toBe(true);
    expect(await owner.release({ ...acquired.lease })).toMatchObject({ status: "identity_mismatch" });
    expect(await new WindowsRuntimeOwnership(api).release(acquired.lease)).toMatchObject({ status: "identity_mismatch" });
    expect(api.close).not.toHaveBeenCalled();
    expect(await owner.release(acquired.lease)).toEqual({ status: "released", message: null });
    expect(api.close.mock.calls).toEqual([[lock], [locks], [directory]]);
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "identity_mismatch" });
  });

  it("原 lease 只注册一个会话，活跃会话阻止目录释放", async () => {
    const { api } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    expect(owner.registerFileSession({ ...acquired.lease })).toMatchObject({ status: "identity_mismatch" });
    expect(new WindowsRuntimeOwnership(api).registerFileSession(acquired.lease)).toMatchObject({ status: "identity_mismatch" });
    const registered = owner.registerFileSession(acquired.lease);
    if (registered.status !== FileSessionStatus.Registered) throw new Error(registered.message);
    expect(Object.isFrozen(registered.session)).toBe(true);
    expect(owner.registerFileSession(acquired.lease)).toMatchObject({ status: "session_active" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(api.close).not.toHaveBeenCalled();
    expect(owner.closeFileSession(acquired.lease, registered.session)).toEqual({ status: "closed", message: null });
    const next = owner.registerFileSession(acquired.lease);
    if (next.status !== FileSessionStatus.Registered) throw new Error(next.message);
    expect(next.session).not.toBe(registered.session);
    expect(owner.closeFileSession(acquired.lease, next.session)).toMatchObject({ status: "closed" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
    expect(owner.registerFileSession(acquired.lease)).toMatchObject({ status: "identity_mismatch" });
  });

  it("复制凭据、伪造会话与其他适配器不能关闭或使会话失效", async () => {
    const { api } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    const registered = owner.registerFileSession(acquired.lease);
    if (registered.status !== FileSessionStatus.Registered) throw new Error(registered.message);
    const foreign = new WindowsRuntimeOwnership(api);
    for (const change of ["closeFileSession", "invalidateFileSession"] as const) {
      expect(owner[change]({ ...acquired.lease }, registered.session)).toMatchObject({ status: "identity_mismatch" });
      expect(owner[change](acquired.lease, { ...registered.session })).toMatchObject({ status: "identity_mismatch" });
      expect(owner[change](acquired.lease, { id: Symbol("forged") })).toMatchObject({ status: "identity_mismatch" });
      expect(foreign[change](acquired.lease, registered.session)).toMatchObject({ status: "identity_mismatch" });
    }
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(api.close).not.toHaveBeenCalled();
    expect(owner.closeFileSession(acquired.lease, registered.session)).toMatchObject({ status: "closed" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
  });

  it("旧会话的迟到关闭与失效回调不能修改新会话", async () => {
    const { api } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    const old = owner.registerFileSession(acquired.lease);
    if (old.status !== FileSessionStatus.Registered) throw new Error(old.message);
    expect(owner.closeFileSession(acquired.lease, old.session)).toMatchObject({ status: "closed" });
    const current = owner.registerFileSession(acquired.lease);
    if (current.status !== FileSessionStatus.Registered) throw new Error(current.message);
    expect(owner.closeFileSession(acquired.lease, old.session)).toMatchObject({ status: "identity_mismatch" });
    expect(owner.invalidateFileSession(acquired.lease, old.session)).toMatchObject({ status: "identity_mismatch" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(owner.closeFileSession(acquired.lease, current.session)).toMatchObject({ status: "closed" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
  });

  it("会话失效后迟到关闭不能解除释放屏障", async () => {
    const { api } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    const registered = owner.registerFileSession(acquired.lease);
    if (registered.status !== FileSessionStatus.Registered) throw new Error(registered.message);
    expect(owner.invalidateFileSession(acquired.lease, registered.session)).toEqual({ status: "invalidated", message: null });
    expect(owner.closeFileSession(acquired.lease, registered.session)).toMatchObject({ status: "invalidated" });
    expect(owner.registerFileSession(acquired.lease)).toMatchObject({ status: "unavailable" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(owner.invalidateFileSession(acquired.lease, registered.session)).toMatchObject({ status: "invalidated" });
    expect(owner.closeFileSession(acquired.lease, registered.session)).toMatchObject({ status: "invalidated" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(api.close).not.toHaveBeenCalled();
  });

  it("已释放 lease 的旧回调不能修改同目录的新持有者", async () => {
    const { api } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const old = await owner.acquire("C:\\runtime");
    if (old.status !== RuntimeAcquireStatus.Owned) throw new Error(old.message);
    const previous = owner.registerFileSession(old.lease);
    if (previous.status !== FileSessionStatus.Registered) throw new Error(previous.message);
    expect(owner.closeFileSession(old.lease, previous.session)).toMatchObject({ status: "closed" });
    expect(await owner.release(old.lease)).toMatchObject({ status: "released" });
    const current = await owner.acquire("C:\\runtime");
    if (current.status !== RuntimeAcquireStatus.Owned) throw new Error(current.message);
    const registered = owner.registerFileSession(current.lease);
    if (registered.status !== FileSessionStatus.Registered) throw new Error(registered.message);
    for (const change of ["closeFileSession", "invalidateFileSession"] as const) {
      expect(owner[change](old.lease, previous.session)).toMatchObject({ status: "identity_mismatch" });
      expect(owner[change](current.lease, previous.session)).toMatchObject({ status: "identity_mismatch" });
      expect(owner[change](old.lease, registered.session)).toMatchObject({ status: "identity_mismatch" });
    }
    expect(await owner.release(current.lease)).toMatchObject({ status: "platform_error" });
    expect(owner.closeFileSession(current.lease, registered.session)).toMatchObject({ status: "closed" });
    expect(await owner.release(current.lease)).toMatchObject({ status: "released" });
  });

  it.each([0, 1, 2])("第 %i 个关闭调用失败后原 lease 只能重试释放", async (index) => {
    const { api, lock, locks, directory } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    const order = [lock, locks, directory];
    let failed = false;
    api.close.mockImplementation((handle) => {
      if (handle === order[index] && !failed) {
        failed = true;
        throw new Win32CallError(Win32ApiCall.CloseHandle, 6);
      }
    });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(owner.registerFileSession(acquired.lease)).toMatchObject({ status: "unavailable" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
    expect(api.close.mock.calls.map(([handle]) => handle)).toEqual([
      ...order.slice(0, index + 1), ...order.slice(index),
    ]);
  });

  it.each([
    [32, "occupied"], [33, "occupied"], [5, "access_denied"],
    [2, "not_found"], [3, "not_found"], [50, "unsupported_filesystem"], [87, "platform_error"],
  ] as const)("获取锁遇到错误码 %i 时返回 %s 并清理目录句柄", async (code, status) => {
    const { api, directory, locks } = backend();
    api.openLock.mockImplementation(() => { throw new Win32CallError(Win32ApiCall.CreateFileW, code); });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status, platform_code: code });
    expect(api.close.mock.calls).toEqual([[locks], [directory]]);
  });

  it("目录打开失败时不关闭未取得的句柄", async () => {
    const { api } = backend();
    api.openDirectory.mockImplementation(() => { throw new Win32CallError(Win32ApiCall.CreateFileW, 3); });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\missing")).toMatchObject({ status: "not_found" });
    expect(api.close).not.toHaveBeenCalled();
  });

  it("目录身份查询失败时释放目录句柄", async () => {
    const { api, directory } = backend();
    api.inspectDirectory.mockImplementation(() => { throw new Win32CallError(Win32ApiCall.GetFileInformationByHandleEx, 87); });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status: "platform_error" });
    expect(api.close.mock.calls).toEqual([[directory]]);
    expect(api.ensureDirectory).not.toHaveBeenCalled();
  });

  it.each([
    { filesystem: "ReFS", drive_type: 3 },
    { filesystem: "NTFS", drive_type: 4 },
  ])("拒绝未经验证的文件系统或远程磁盘：%j", async (storage) => {
    const { api, inspection, directory } = backend();
    api.inspectDirectory.mockReturnValue({ ...inspection, ...storage });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status: "unsupported_filesystem" });
    expect(api.openLock).not.toHaveBeenCalled();
    expect(api.close.mock.calls).toEqual([[directory]]);
  });

  it("locks 条目为重解析点时拒绝获取，并释放运行目录句柄", async () => {
    const { api, directory } = backend();
    api.openDirectoryNoFollow.mockImplementation(() => { throw new Win32CallError(Win32ValidationErrorCode.DirectoryReparsePoint, 4390); });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status: "platform_error", platform_code: 4390 });
    expect(api.openDirectoryNoFollow).toHaveBeenCalledWith("\\\\?\\C:\\runtime\\locks");
    expect(api.openLock).not.toHaveBeenCalled();
    expect(api.close.mock.calls).toEqual([[directory]]);
  });

  it("按已持 locks 句柄的实际大小写路径打开锁文件", async () => {
    const { api, inspection } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    api.inspectDirectory.mockReturnValueOnce(inspection).mockReturnValueOnce({
      ...inspection, identity: { ...inspection.identity, canonical_path: "\\\\?\\C:\\runtime\\LOCKS", directory_file_id: "uppercase-locks" },
    });
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    expect(api.openDirectory).toHaveBeenCalledTimes(1);
    expect(api.openDirectoryNoFollow).toHaveBeenCalledWith("\\\\?\\C:\\runtime\\locks");
    expect(api.openLock).toHaveBeenCalledWith("\\\\?\\C:\\runtime\\LOCKS\\service.lock");
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
  });

  it("locks 卷身份不匹配时释放已取得的目录句柄", async () => {
    const { api, inspection, directory, locks } = backend();
    api.inspectDirectory.mockReturnValueOnce(inspection).mockReturnValueOnce({
      ...inspection, identity: { ...inspection.identity, volume_id: "different-volume" },
    });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status: "platform_error" });
    expect(api.openLock).not.toHaveBeenCalled();
    expect(api.close.mock.calls).toEqual([[locks], [directory]]);
  });

  it("祖先目录改名后仍按原凭据释放全部句柄", async () => {
    const { api, inspection, lock, locks, directory } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    api.inspectDirectory.mockClear().mockReturnValueOnce({ ...inspection,
      identity: { ...inspection.identity, canonical_path: "\\\\?\\C:\\moved\\runtime" } });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
    expect(api.inspectDirectory).not.toHaveBeenCalled();
    expect(api.close.mock.calls).toEqual([[lock], [locks], [directory]]);
  });

  it("获取失败后逐个尝试清理，并报告句柄释放错误", async () => {
    const { api, directory, locks } = backend();
    api.openLock.mockImplementation(() => { throw new Win32CallError(Win32ApiCall.CreateFileW, 32); });
    api.close.mockImplementationOnce(() => { throw new Win32CallError(Win32ApiCall.CloseHandle, 6); });
    expect(await new WindowsRuntimeOwnership(api).acquire("C:\\runtime")).toMatchObject({ status: "platform_error" });
    expect(api.close.mock.calls).toEqual([[locks], [directory]]);
  });

  it("释放失败后可用原 lease 重试，且不重复关闭已释放句柄", async () => {
    const { api, directory, locks, lock } = backend();
    const owner = new WindowsRuntimeOwnership(api);
    const acquired = await owner.acquire("C:\\runtime");
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    api.close.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Win32CallError(Win32ApiCall.CloseHandle, 6); });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "platform_error" });
    expect(await owner.release(acquired.lease)).toMatchObject({ status: "released" });
    expect(api.close.mock.calls).toEqual([[lock], [locks], [locks], [directory]]);
  });
});
