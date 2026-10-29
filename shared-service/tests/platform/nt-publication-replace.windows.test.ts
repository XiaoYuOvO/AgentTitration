import { NtRelativeOpenStatus } from "../../src/infrastructure/platform/nt-relative-file.js";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNtPublicationApi } from "../../src/infrastructure/platform/nt-publication-file.js";
import { ntPublicationExAbiLayout } from "../../src/infrastructure/platform/nt-publication-native.js";
import { createNtRelativeFileApi } from "../../src/infrastructure/platform/nt-relative-file.js";
import { NtChildKind } from "../../src/infrastructure/platform/nt-relative-native.js";
import { createFileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("保留旧目标句柄的 NT 扩展替换", () => {
  let root: string;
  let directory: Win32Handle;
  let files: ReturnType<typeof createFileReadWin32Api>;
  let relative: ReturnType<typeof createNtRelativeFileApi>;
  let publication: ReturnType<typeof createNtPublicationApi>;
  let parents: Win32Handle[];
  let children: Win32Handle[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-nt-replace-"));
    parents = [];
    children = [];
    files = createFileReadWin32Api();
    relative = createNtRelativeFileApi();
    publication = createNtPublicationApi();
    await mkdir(join(root, "目录"));
    const parent = files.openDirectoryNoFollow(root);
    parents.push(parent);
    const opened = relative.openChild(parent, "目录", NtChildKind.Directory);
    if (opened.status !== NtRelativeOpenStatus.Opened) throw new Error(JSON.stringify(opened));
    directory = opened.handle;
    children.push(directory);
  });

  afterEach(async () => {
    if (relative.status().invalidated || publication.status().invalidated) throw new Error("后端已隔离，测试现场保留至进程退出。");
    while (children.length > 0) {
      relative.close(children[children.length - 1]!);
      children.pop();
    }
    while (parents.length > 0) {
      files.close(parents[parents.length - 1]!);
      parents.pop();
    }
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-nt-replace-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  function child(name: string, kind: NtChildKind): Win32Handle {
    const opened = relative.openChild(directory, name, kind);
    if (opened.status !== NtRelativeOpenStatus.Opened) throw new Error(JSON.stringify(opened));
    children.push(opened.handle);
    return opened.handle;
  }
  function close(handle: Win32Handle): void {
    relative.close(handle);
    children.splice(children.indexOf(handle), 1);
  }
  async function prepare(name: string, text: string): Promise<void> {
    const handle = await open(join(root, "目录", name), "wx");
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  const text = (handle: Win32Handle) => Buffer.from(files.read(handle, { offset: 0, max_bytes: 128 }).bytes).toString("utf8");

  it("旧目标允许删除共享并持续持有时替换，备份保留旧字节", async () => {
    expect(ntPublicationExAbiLayout()).toEqual({
      size: 24, alignment: 8, offsets: { Flags: 0, RootDirectory: 8, FileNameLength: 16, FileName: 20 },
    });
    await prepare("候选😀.json", "new bytes");
    await prepare("入口😀.json", "old bytes");
    const source = child("候选😀.json", NtChildKind.PublicationFile);
    const existing = child("入口😀.json", NtChildKind.PublicationTarget);
    const backup = `.publication-backup-${randomUUID()}`;
    expect(publication.linkNoReplace(existing, directory, backup)).toEqual({ status: "completed", ntstatus: 0 });
    expect(publication.renameReplacePosix(source, directory, "入口😀.json", existing)).toEqual({ status: "completed", ntstatus: 0 });
    expect(text(existing)).toBe("old bytes");
    close(source);
    expect(text(child("入口😀.json", NtChildKind.ReadFile))).toBe("new bytes");
    expect(text(existing)).toBe("old bytes");
    close(existing);
    expect(text(child(backup, NtChildKind.ReadFile))).toBe("old bytes");
    expect(relative.openChild(directory, "候选😀.json", NtChildKind.ReadFile)).toMatchObject({ status: "fault", dos_code: 2 });
    expect(publication.status()).toEqual({ invalidated: false, retained_attempts: 0 });
  });

  it("目标缺失时预先打开拒绝，保留候选且不创建入口", async () => {
    await prepare("候选.json", "prepared bytes");
    const source = child("候选.json", NtChildKind.PublicationFile);
    expect(relative.openChild(directory, "missing.json", NtChildKind.PublicationTarget)).toMatchObject({ status: "fault", dos_code: 2 });
    expect(text(source)).toBe("prepared bytes");
    expect(await readdir(join(root, "目录"))).toEqual(["候选.json"]);
    expect(publication.status()).toEqual({ invalidated: false, retained_attempts: 0 });
  });
});
