import { NtRelativeOpenStatus } from "../../src/infrastructure/platform/nt-relative-file.js";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNtPublicationApi } from "../../src/infrastructure/platform/nt-publication-file.js";
import { ntPublicationAbiLayout } from "../../src/infrastructure/platform/nt-publication-native.js";
import { createNtRelativeFileApi } from "../../src/infrastructure/platform/nt-relative-file.js";
import { NtChildKind } from "../../src/infrastructure/platform/nt-relative-native.js";
import { createFileReadWin32Api } from "../../src/infrastructure/platform/win32-file-read.js";
import type { Win32Handle } from "../../src/infrastructure/platform/win32-runtime.js";

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("NT 父句柄相对改名与硬链接", () => {
  let root: string;
  let directory: Win32Handle;
  let files: ReturnType<typeof createFileReadWin32Api>;
  let relative: ReturnType<typeof createNtRelativeFileApi>;
  let publication: ReturnType<typeof createNtPublicationApi>;
  let parents: Win32Handle[];
  let children: Win32Handle[];

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-nt-publication-"));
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
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-nt-publication-")) {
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

  it("Unicode 候选改名成功，已有入口保持不覆盖", async () => {
    expect(ntPublicationAbiLayout()).toEqual({
      name_information: { size: 24, alignment: 8, offsets: { ReplaceIfExists: 0, RootDirectory: 8, FileNameLength: 16, FileName: 20 } },
      io_status_block: { size: 16, alignment: 8, offsets: { Status: 0, Pointer: 0, Information: 8 } },
    });
    await prepare("候选😀.json", "new bytes");
    const source = child("候选😀.json", NtChildKind.PublicationFile);
    expect(publication.renameNoReplace(source, directory, "入口😀.json")).toEqual({ status: "completed", ntstatus: 0 });
    close(source);
    expect(relative.openChild(directory, "候选😀.json", NtChildKind.ReadFile)).toMatchObject({ status: "fault", dos_code: 2 });
    const target = child("入口😀.json", NtChildKind.ReadFile);
    expect(text(target)).toBe("new bytes");
    close(target);
    await prepare("另一个候选.json", "other bytes");
    const candidate = child("另一个候选.json", NtChildKind.PublicationFile);
    expect(publication.renameNoReplace(candidate, directory, "入口😀.json"))
      .toMatchObject({ status: "fault", operation: "NtSetInformationFile", dos_code: 183 });
    close(candidate);
    expect(text(child("入口😀.json", NtChildKind.ReadFile))).toBe("new bytes");
    expect(text(child("另一个候选.json", NtChildKind.ReadFile))).toBe("other bytes");
    expect(publication.status()).toEqual({ invalidated: false, retained_attempts: 0 });
  });

  it("旧目标硬链接备份保留原字节，缺失目标不创建", async () => {
    await prepare("旧入口.json", "original bytes");
    const original = child("旧入口.json", NtChildKind.PublicationFile);
    const backup = `.publication-backup-${randomUUID()}`;
    expect(publication.linkNoReplace(original, directory, backup)).toEqual({ status: "completed", ntstatus: 0 });
    close(original);
    expect(text(child("旧入口.json", NtChildKind.ReadFile))).toBe("original bytes");
    expect(text(child(backup, NtChildKind.ReadFile))).toBe("original bytes");
    expect(relative.openChild(directory, "missing.json", NtChildKind.PublicationFile)).toMatchObject({ status: "fault", dos_code: 2 });
    expect((await readdir(join(root, "目录"))).sort()).toEqual([backup, "旧入口.json"].sort());
    expect(publication.status()).toEqual({ invalidated: false, retained_attempts: 0 });
  });
});
