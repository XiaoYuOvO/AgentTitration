import { Win32Operation } from "../../src/infrastructure/platform/native-file-errors.js";
import { RuntimeAcquireStatus } from "../../src/ports/platform.js";
import { mkdir, mkdtemp, readFile, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as koffi from "koffi";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AcquireRuntimeResult, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { Win32CallError } from "../../src/infrastructure/platform/win32-runtime.js";

function enableCaseSensitivity(path: string): void {
  const library = koffi.load("kernel32.dll");
  const createFile = library.func("void * __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)");
  const setInformation = library.func("int __stdcall SetFileInformationByHandle(void *handle, int infoClass, void *buffer, uint32_t size)");
  const closeHandle = library.func("int __stdcall CloseHandle(void *handle)");
  const getLastError = library.func("uint32_t __stdcall GetLastError()");
  const handle: unknown = createFile(path, 0x100, 0x3, null, 3, 0x02000000, null);
  const code = Number(getLastError());
  if (handle === null || koffi.address(handle) === 0xffffffffffffffffn) throw new Win32CallError(Win32Operation.CreateFileW, code);
  try {
    const flags = Buffer.alloc(4);
    flags.writeUInt32LE(1);
    if (!setInformation(handle, 23, flags, 4)) throw new Win32CallError(Win32Operation.SetFileInformationByHandle, Number(getLastError()));
  } finally {
    if (!closeHandle(handle)) throw new Win32CallError(Win32Operation.CloseHandle, Number(getLastError()));
  }
}

function owned(result: AcquireRuntimeResult): RuntimeLease {
  if (result.status !== RuntimeAcquireStatus.Owned) throw new Error(`${result.status}: ${result.message} (${result.platform_code})`);
  return result.lease;
}

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("Win32 本机 NTFS 目录锁", () => {
  let root: string;
  let runtime: string;
  let leases: { owner: WindowsRuntimeOwnership; lease: RuntimeLease }[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-platform-"));
    runtime = join(root, "runtime");
    await mkdir(runtime);
    leases = [];
  });

  afterEach(async () => {
    for (const held of leases) await held.owner.release(held.lease);
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-platform-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  async function acquire(owner: WindowsRuntimeOwnership, path = runtime): Promise<RuntimeLease> {
    const lease = owned(await owner.acquire(path));
    leases.push({ owner, lease });
    return lease;
  }

  it("取得文本身份，独占锁文件，并在释放后重新取得同一身份", async () => {
    const first = new WindowsRuntimeOwnership();
    const second = new WindowsRuntimeOwnership();
    const lease = await acquire(first);
    expect(lease.identity.canonical_path.startsWith("\\\\?\\")).toBe(true);
    expect(lease.identity.volume_id).toMatch(/^[0-9a-f]{16}$/);
    expect(lease.identity.directory_file_id).toMatch(/^[0-9a-f]{32}$/);
    expect(await second.acquire(runtime)).toMatchObject({ status: "occupied", platform_code: 32 });
    await expect(readFile(join(runtime, "locks", "service.lock"))).rejects.toBeInstanceOf(Error);
    await expect(rename(runtime, join(root, "renamed"))).rejects.toBeInstanceOf(Error);
    expect(await first.release({ ...lease })).toMatchObject({ status: "identity_mismatch" });
    expect(await second.acquire(runtime)).toMatchObject({ status: "occupied" });
    expect(await first.release(lease)).toEqual({ status: "released", message: null });
    expect(await readFile(join(runtime, "locks", "service.lock"))).toHaveLength(0);
    expect((await acquire(second)).identity).toEqual(lease.identity);
  });

  it("路径大小写和 junction 别名不能绕过独占", async (context) => {
    const alias = join(root, "alias");
    try {
      await symlink(runtime, alias, "junction");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && (cause.code === "EPERM" || cause.code === "EACCES")) {
        context.skip("当前环境不能创建 junction。");
        return;
      }
      throw cause;
    }
    const first = new WindowsRuntimeOwnership();
    const second = new WindowsRuntimeOwnership();
    const lease = await acquire(first);
    expect(await second.acquire(alias)).toMatchObject({ status: "occupied" });
    expect(await second.acquire(runtime.toUpperCase())).toMatchObject({ status: "occupied" });
    expect(await first.release(lease)).toMatchObject({ status: "released" });
    expect((await acquire(second, alias)).identity).toEqual(lease.identity);
  });

  it("locks 为 junction 时拒绝获取，并释放原条目句柄", async (context) => {
    const target = join(root, "lock-target");
    const entry = join(runtime, "locks");
    await mkdir(target);
    try {
      await symlink(target, entry, "junction");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && (cause.code === "EPERM" || cause.code === "EACCES")) {
        context.skip("当前环境不能创建 junction。");
        return;
      }
      throw cause;
    }
    const owner = new WindowsRuntimeOwnership();
    const result = await owner.acquire(runtime);
    if (result.status === RuntimeAcquireStatus.Owned) leases.push({ owner, lease: result.lease });
    expect(result).toMatchObject({ status: "platform_error", platform_code: 4390 });
    await rm(entry);
    await mkdir(entry);
    await acquire(owner);
  });

  it("大小写敏感目录拒绝 locks 到 LOCKS 的 junction", async (context) => {
    try {
      enableCaseSensitivity(runtime);
    } catch (cause) {
      if (cause instanceof Win32CallError && [5, 50, 87, 1314].includes(cause.code)) {
        context.skip(`当前环境不能启用目录大小写敏感：${cause.code}。`);
        return;
      }
      throw cause;
    }
    const target = join(runtime, "LOCKS");
    const entry = join(runtime, "locks");
    await mkdir(target);
    try {
      await symlink(target, entry, "junction");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && (cause.code === "EPERM" || cause.code === "EACCES")) {
        context.skip("当前环境不能创建 junction。");
        return;
      }
      throw cause;
    }
    const owner = new WindowsRuntimeOwnership();
    const result = await owner.acquire(runtime);
    if (result.status === RuntimeAcquireStatus.Owned) leases.push({ owner, lease: result.lease });
    expect(result).toMatchObject({ status: "platform_error", platform_code: 4390 });
    await rm(entry);
    await mkdir(entry);
    await acquire(owner);
    await expect(readFile(join(target, "service.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(entry, "service.lock"))).rejects.toBeInstanceOf(Error);
    expect(await new WindowsRuntimeOwnership().acquire(runtime)).toMatchObject({ status: "occupied" });
  });

  it("路径不存在时报告 not_found，后续创建目录后可取得锁", async () => {
    const owner = new WindowsRuntimeOwnership();
    const missing = join(root, "missing");
    expect(await owner.acquire(missing)).toMatchObject({ status: "not_found" });
    await mkdir(missing);
    await acquire(owner, missing);
  });

  it("锁路径为目录时报告失败，并释放目录身份句柄", async () => {
    await mkdir(join(runtime, "locks", "service.lock"), { recursive: true });
    expect(await new WindowsRuntimeOwnership().acquire(runtime)).toMatchObject({ status: "access_denied" });
    await rename(runtime, join(root, "renamed"));
  });
});
