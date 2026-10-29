import { Win32Operation } from "../../src/infrastructure/platform/native-file-errors.js";
import { NtChildKind } from "../../src/infrastructure/platform/nt-relative-native.js";
import { NtRelativeOpenStatus } from "../../src/infrastructure/platform/nt-relative-file.js";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as koffi from "koffi";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNtRelativeFileApi } from "../../src/infrastructure/platform/nt-relative-file.js";
import type { NtRelativeOpenResult } from "../../src/infrastructure/platform/nt-relative-file.js";
import { ntRelativeAbiLayout } from "../../src/infrastructure/platform/nt-relative-native.js";
import { createFileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import type { FileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import { createRuntimeWin32Api, Win32CallError } from "../../src/infrastructure/platform/win32-runtime.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";
import { RuntimePathError } from "../../src/infrastructure/platform/runtime-path.js";

function opened(result: NtRelativeOpenResult): Win32Handle {
  if (result.status !== NtRelativeOpenStatus.Opened) throw new Error(JSON.stringify(result));
  return result.handle;
}
function enableCaseSensitivity(path: string): void {
  const library = koffi.load("kernel32.dll");
  const createFile = library.func("void * __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)");
  const setInformation = library.func("int __stdcall SetFileInformationByHandle(void *handle, int infoClass, void *buffer, uint32_t size)");
  const closeHandle = library.func("int __stdcall CloseHandle(void *handle)");
  const getLastError = library.func("uint32_t __stdcall GetLastError()");
  const value: unknown = createFile(path, 0x100, 3, null, 3, 0x02000000, null);
  const code = Number(getLastError());
  if (value === null || koffi.address(value) === 0xffffffffffffffffn) throw new Win32CallError(Win32Operation.CreateFileW, code);
  try {
    const flags = Buffer.alloc(4);
    flags.writeUInt32LE(1);
    if (!setInformation(value, 23, flags, 4)) throw new Win32CallError(Win32Operation.SetFileInformationByHandle, Number(getLastError()));
  } finally {
    if (!closeHandle(value)) throw new Win32CallError(Win32Operation.CloseHandle, Number(getLastError()));
  }
}

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("NT 父句柄相对只读打开", () => {
  let root: string;
  let files: FileReadWin32Api;
  let api: ReturnType<typeof createNtRelativeFileApi>;
  let parents: Win32Handle[];
  let children: Win32Handle[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-nt-relative-"));
    parents = [];
    children = [];
    files = createFileReadWin32Api();
    api = createNtRelativeFileApi();
  });
  afterEach(async () => {
    if (api.status().invalidated) throw new Error("后端已隔离，测试现场保留至进程退出。");
    while (children.length > 0) {
      api.close(children[children.length - 1]!);
      children.pop();
    }
    while (parents.length > 0) {
      files.close(parents[parents.length - 1]!);
      parents.pop();
    }
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-nt-relative-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  function parent(path = root): Win32Handle {
    const handle = files.openDirectoryNoFollow(path);
    parents.push(handle);
    return handle;
  }
  function child(directory: Win32Handle, name: string, kind: NtChildKind): Win32Handle {
    const handle = opened(api.openChild(directory, name, kind));
    children.push(handle);
    return handle;
  }
  const text = (handle: Win32Handle) => Buffer.from(files.read(handle, { offset: 0, max_bytes: 128 }).bytes).toString("utf8");

  it("x64 结构的 sizeof、alignof 与 offsetof 匹配", () => {
    expect(ntRelativeAbiLayout()).toEqual({
      unicode_string: { size: 16, alignment: 8, offsets: { Length: 0, MaximumLength: 2, Buffer: 8 } },
      object_attributes: { size: 48, alignment: 8, offsets: {
        Length: 0, RootDirectory: 8, ObjectName: 16, Attributes: 24, SecurityDescriptor: 32, SecurityQualityOfService: 40,
      } },
      io_status_block: { size: 16, alignment: 8, offsets: { Status: 0, Pointer: 0, Information: 8 } },
    });
  });

  it("逐段打开目录和 Unicode 文件，继续复用读取原语", async () => {
    await mkdir(join(root, "目录"));
    await writeFile(join(root, "目录", "结果😀.json"), "original bytes");
    const directory = child(parent(), "目录", NtChildKind.Directory);
    expect(files.attributes(directory)).toEqual({ directory: true, reparse_point: false });
    const file = child(directory, "结果😀.json", NtChildKind.ReadFile);
    expect(text(file)).toBe("original bytes");
    expect(api.status()).toEqual({ invalidated: false, held_handles: 2, retained_attempts: 0 });
  });

  it("非法及超长单段不进入原生打开", () => {
    const directory = parent();
    for (const name of ["", ".", "..", "a/b", "a\\b", "C:a", "NUL.txt", "a".repeat(32_767)]) {
      expect(() => api.openChild(directory, name, NtChildKind.ReadFile)).toThrowError(RuntimePathError);
    }
    expect(api.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
  });

  it("缺失名称、种类错误及非目录父句柄保留 NT 故障", async () => {
    const directory = parent();
    await writeFile(join(root, "file"), "file");
    await mkdir(join(root, "folder"));
    expect(api.openChild(directory, "missing", NtChildKind.ReadFile)).toMatchObject({ status: "fault", operation: "NtCreateFile", dos_code: 2 });
    expect(api.openChild(directory, "file", NtChildKind.Directory).status).toBe("fault");
    expect(api.openChild(directory, "folder", NtChildKind.ReadFile).status).toBe("fault");
    const file = child(directory, "file", NtChildKind.ReadFile);
    expect(api.openChild(file, "missing", NtChildKind.ReadFile).status).toBe("fault");
    expect(api.status().invalidated).toBe(false);
  });

  it("关闭的父句柄打开失败，仍允许有效父句柄继续使用", async () => {
    await writeFile(join(root, "file"), "retained");
    const valid = parent();
    const closed = parent();
    files.close(parents[parents.length - 1]!);
    parents.pop();
    expect(api.openChild(closed, "file", NtChildKind.ReadFile)).toMatchObject({ status: "fault", ntstatus: -1_073_741_816, dos_code: 6 });
    expect(text(child(valid, "file", NtChildKind.ReadFile))).toBe("retained");
  });

  it("junction 为重解析条目时拒绝，关闭后不残留登记", async () => {
    await mkdir(join(root, "target"));
    await symlink(join(root, "target"), join(root, "junction"), "junction");
    const result = api.openChild(parent(), "junction", NtChildKind.Directory);
    expect(result.status).toBe("fault");
    expect(api.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
    await rename(join(root, "junction"), join(root, "moved"));
  });

  it("文件符号链接为重解析条目时拒绝", async (context) => {
    await writeFile(join(root, "target"), "target");
    try {
      await symlink(join(root, "target"), join(root, "link"), "file");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && (cause.code === "EPERM" || cause.code === "EACCES")) {
        context.skip("当前环境无权创建文件符号链接。");
        return;
      }
      throw cause;
    }
    expect(api.openChild(parent(), "link", NtChildKind.ReadFile)).toMatchObject({ status: "fault", operation: "RejectReparsePoint" });
    expect(api.status().held_handles).toBe(0);
  });

  it("大小写敏感目录中的双名分别打开", async (context) => {
    try { enableCaseSensitivity(root); } catch (cause) {
      if (cause instanceof Win32CallError && [5, 50, 87, 1314].includes(cause.code)) {
        context.skip(`当前环境不能启用目录大小写敏感：${cause.code}。`);
        return;
      }
      throw cause;
    }
    await writeFile(join(root, "Entry"), "upper");
    await writeFile(join(root, "entry"), "lower");
    const directory = parent();
    expect(text(child(directory, "Entry", NtChildKind.ReadFile))).toBe("upper");
    expect(text(child(directory, "entry", NtChildKind.ReadFile))).toBe("lower");
  });

  it("祖先改名和旧名替身不能让相对打开读到替身", async () => {
    const ancestor = join(root, "ancestor");
    const runtime = join(ancestor, "runtime");
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "file"), "original");
    const directory = parent(runtime);
    try {
      await rename(ancestor, join(root, "moved"));
    } catch (cause) {
      if (!(cause instanceof Error && "code" in cause && ["EPERM", "EACCES", "EBUSY"].includes(String(cause.code)))) throw cause;
      expect(text(child(directory, "file", NtChildKind.ReadFile))).toBe("original");
      return;
    }
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "file"), "replacement");
    expect(text(child(directory, "file", NtChildKind.ReadFile))).toBe("original");
  });

  it("测试父句柄在父目录改名并创建旧名替身后仍打开原对象", async () => {
    const ancestor = join(root, "ancestor");
    const runtime = join(ancestor, "runtime");
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "file"), "original");
    const library = koffi.load("kernel32.dll");
    const createFile = library.func("void * __stdcall CreateFileW(str16 path, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)");
    const getLastError = library.func("uint32_t __stdcall GetLastError()");
    const value: unknown = createFile(runtime, 0xa0, 0x7, null, 3, 0x02200000, null);
    const code = Number(getLastError());
    if (value === null || koffi.address(value) === 0xffffffffffffffffn) throw new Win32CallError(Win32Operation.CreateFileW, code);
    const directory: Win32Handle = { value };
    parents.push(directory);
    await rename(runtime, join(ancestor, "moved-runtime"));
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, "file"), "replacement");
    expect(text(child(directory, "file", NtChildKind.ReadFile))).toBe("original");
    expect(text(child(parent(runtime), "file", NtChildKind.ReadFile))).toBe("replacement");
  });

  it("持有目录或文件时禁止直接改名，独占打开冲突不使后端失效", async () => {
    await mkdir(join(root, "folder"));
    await writeFile(join(root, "folder", "file"), "original");
    const directory = child(parent(), "folder", NtChildKind.Directory);
    child(directory, "file", NtChildKind.ReadFile);
    await expect(rename(join(root, "folder"), join(root, "renamed"))).rejects.toBeInstanceOf(Error);
    await expect(rename(join(root, "folder", "file"), join(root, "folder", "renamed"))).rejects.toBeInstanceOf(Error);
    const exclusive = createRuntimeWin32Api().openLock(join(root, "exclusive"));
    parents.push(exclusive);
    const result = api.openChild(parents[0]!, "exclusive", NtChildKind.ReadFile);
    expect(result).toMatchObject({ status: "fault", operation: "NtCreateFile", dos_code: 32 });
    expect(api.status().invalidated).toBe(false);
  });
});
