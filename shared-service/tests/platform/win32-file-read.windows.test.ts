import { mkdir, mkdtemp, open, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import type { FileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("Win32 只读文件原语", () => {
  let root: string;
  let api: FileReadWin32Api;
  let held: Win32Handle[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-file-read-"));
    held = [];
    api = createFileReadWin32Api();
  });

  afterEach(async () => {
    while (held.length > 0) closeLast();
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-file-read-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  function keep(handle: Win32Handle): Win32Handle {
    held.push(handle);
    return handle;
  }

  function closeLast(): void {
    api.close(held[held.length - 1]!);
    held.pop();
  }

  it("按字节偏移读取，返回短读、精确边界及跨 EOF 结果", async () => {
    const path = join(root, "bytes.bin");
    const bytes = Buffer.from([0, 128, 255, 10, 20, 30]);
    await writeFile(path, bytes);
    const handle = keep(api.openReadNoFollow(path));
    expect(api.attributes(handle)).toEqual({ directory: false, reparse_point: false });
    expect(api.size(handle)).toBe(bytes.length);
    expect(api.read(handle, { offset: 2, max_bytes: 2 })).toEqual({ bytes: Buffer.from([255, 10]), eof: false });
    expect(api.read(handle, { offset: 4, max_bytes: 2 })).toEqual({ bytes: Buffer.from([20, 30]), eof: true });
    expect(api.read(handle, { offset: 4, max_bytes: 10 })).toEqual({ bytes: Buffer.from([20, 30]), eof: true });
    expect(api.read(handle, { offset: 6, max_bytes: 1 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
    expect(api.read(handle, { offset: 16, max_bytes: 1 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
    expect(await readFile(path)).toEqual(bytes);
  });

  it("零长读取保持 EOF 语义，空文件返回空字节", async () => {
    const path = join(root, "bytes.bin");
    await writeFile(path, Buffer.from([1, 2]));
    const handle = keep(api.openReadNoFollow(path));
    expect(api.read(handle, { offset: 0, max_bytes: 0 })).toEqual({ bytes: Buffer.alloc(0), eof: false });
    expect(api.read(handle, { offset: 2, max_bytes: 0 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
    expect(api.read(handle, { offset: 3, max_bytes: 0 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
    const empty = join(root, "empty.bin");
    await writeFile(empty, Buffer.alloc(0));
    const emptyHandle = keep(api.openReadNoFollow(empty));
    expect(api.size(emptyHandle)).toBe(0);
    expect(api.read(emptyHandle, { offset: 0, max_bytes: 0 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
    expect(api.read(emptyHandle, { offset: 0, max_bytes: 1 })).toEqual({ bytes: Buffer.alloc(0), eof: true });
  });

  it("读取上限为 1 MiB，拒绝非法偏移、长度及不安全的和", async () => {
    const path = join(root, "large.bin");
    const bytes = Buffer.alloc(1_048_577, 165);
    await writeFile(path, bytes);
    const handle = keep(api.openReadNoFollow(path));
    const maximum = api.read(handle, { offset: 0, max_bytes: 1_048_576 });
    expect(maximum.bytes).toEqual(bytes.subarray(0, 1_048_576));
    expect(maximum.eof).toBe(false);
    expect(api.read(handle, { offset: 1_048_576, max_bytes: 1 })).toEqual({ bytes: Buffer.from([165]), eof: true });
    for (const [offset, max_bytes] of [
      [-1, 1], [0.5, 1], [NaN, 1], [Infinity, 1], [Number.MAX_SAFE_INTEGER + 1, 0],
      [0, -1], [0, 0.5], [0, NaN], [0, Infinity], [0, 1_048_577], [Number.MAX_SAFE_INTEGER, 1],
    ] as const) {
      expect(() => api.read(handle, { offset, max_bytes })).toThrowError(expect.objectContaining({ operation: "ReadRange", code: 87 }));
    }
  });

  it("只打开既有文件，不创建缺失文件或截断内容", async () => {
    const missing = join(root, "missing.bin");
    expect(() => api.openReadNoFollow(missing)).toThrowError(expect.objectContaining({ operation: "CreateFileW", code: 2 }));
    await expect(stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
    const path = join(root, "existing.bin");
    await writeFile(path, "preserved");
    const handle = keep(api.openReadNoFollow(path));
    expect(api.size(handle)).toBe(9);
    expect(await readFile(path, "utf8")).toBe("preserved");
  });

  it("共享读取和写入，同时阻止持有期间重命名", async () => {
    const path = join(root, "shared.bin");
    await writeFile(path, Buffer.from([1, 2, 3]));
    const handle = keep(api.openReadNoFollow(path));
    const reader = keep(api.openReadNoFollow(path));
    expect(api.read(reader, { offset: 0, max_bytes: 1 }).bytes).toEqual(Buffer.from([1]));
    const writer = await open(path, "r+");
    try {
      await writer.write(Buffer.from([255]), 0, 1, 1);
    } finally {
      await writer.close();
    }
    expect(api.read(handle, { offset: 1, max_bytes: 1 }).bytes).toEqual(Buffer.from([255]));
    const renamed = join(root, "renamed.bin");
    await expect(rename(path, renamed)).rejects.toBeInstanceOf(Error);
    closeLast();
    closeLast();
    await rename(path, renamed);
  });

  it("复用目录原语，并让调用层检查目录条目属性", async () => {
    const directory = keep(api.openDirectoryNoFollow(root));
    const inspected = api.inspectDirectory(directory);
    expect(inspected.filesystem).toBe("NTFS");
    expect(inspected.identity.directory_file_id).toMatch(/^[0-9a-f]{32}$/);
    const entry = keep(api.openReadNoFollow(root));
    expect(api.attributes(entry)).toEqual({ directory: true, reparse_point: false });
  });

  it("nofollow 保留 junction 条目，属性检查不跟随目标", async () => {
    const target = join(root, "target");
    const entry = join(root, "junction");
    await mkdir(target);
    await symlink(target, entry, "junction");
    const handle = keep(api.openReadNoFollow(entry));
    expect(api.attributes(handle)).toEqual({ directory: true, reparse_point: true });
    expect(() => api.openDirectoryNoFollow(entry)).toThrowError(expect.objectContaining({ code: 4390 }));
    await expect(rename(entry, join(root, "moved-junction"))).rejects.toBeInstanceOf(Error);
  });

  it("nofollow 保留文件符号链接供调用层拒绝", async (context) => {
    const target = join(root, "target.bin");
    const entry = join(root, "link.bin");
    await writeFile(target, "target");
    try {
      await symlink(target, entry, "file");
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && (cause.code === "EPERM" || cause.code === "EACCES")) {
        context.skip("当前环境无权创建文件符号链接。");
        return;
      }
      throw cause;
    }
    const handle = keep(api.openReadNoFollow(entry));
    expect(api.attributes(handle)).toEqual({ directory: false, reparse_point: true });
  });

  it("已关闭句柄的元数据与读取失败保留 Windows 错误码", async () => {
    const path = join(root, "closed.bin");
    await writeFile(path, "closed");
    const handle = keep(api.openReadNoFollow(path));
    closeLast();
    expect(() => api.attributes(handle)).toThrowError(expect.objectContaining({ operation: "GetFileInformationByHandleEx", code: 6 }));
    expect(() => api.size(handle)).toThrowError(expect.objectContaining({ operation: "GetFileSizeEx", code: 6 }));
    expect(() => api.read(handle, { offset: 0, max_bytes: 1 })).toThrowError(expect.objectContaining({ operation: "SetFilePointerEx", code: 6 }));
  });
});
