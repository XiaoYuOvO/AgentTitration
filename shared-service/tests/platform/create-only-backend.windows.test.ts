import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileResult } from "../../src/ports/platform.js";
import { createRuntimeWin32Api } from "../../src/infrastructure/platform/win32-runtime.js";
import { createFileSessionBackend } from "../../src/infrastructure/platform/file-session-backend.js";
import { parsePublicationPaths } from "../../src/infrastructure/platform/file-session-paths.js";

const hooks = vi.hoisted(() => ({
  beforeLink: undefined as (() => void) | undefined,
  beforeRead: undefined as (() => void) | undefined,
  beforeUnlink: undefined as (() => void) | undefined,
}));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync(source: string, target: string) { hooks.beforeLink?.(); fs.linkSync(source, target); },
    unlinkSync(path: string) { hooks.beforeUnlink?.(); fs.unlinkSync(path); },
    readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number) {
      hooks.beforeRead?.();
      return fs.readSync(fd, buffer, offset, length, position);
    },
  };
});

function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("Windows 不覆盖文件发布", () => {
  let root: string, source: string, target: string, backend: ReturnType<typeof createFileSessionBackend>;
  const paths = parsePublicationPaths(".candidate", "manifest.json", undefined);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-file-publication-"));
    source = join(root, ".candidate");
    target = join(root, "manifest.json");
    await writeFile(source, "candidate", { flag: "wx", flush: true });
    const runtime = createRuntimeWin32Api(), directory = runtime.openDirectory(root);
    try { backend = createFileSessionBackend(runtime.inspectDirectory(directory).identity, true); }
    finally { runtime.close(directory); }
    value(backend.start());
  });

  afterEach(async () => {
    hooks.beforeLink = undefined;
    hooks.beforeRead = undefined;
    hooks.beforeUnlink = undefined;
    if (!backend.status().invalidated) value(backend.shutdown());
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-file-publication-")) throw new Error("测试目录超出预期范围。");
    await rm(root, { recursive: true, force: true });
  });

  it("链接时已存在目标，保留目标与待发布文件", async () => {
    hooks.beforeLink = () => { writeFileSync(target, "existing", { flag: "wx", flush: true }); };
    expect(backend.publishCreateOnly(paths)).toMatchObject({
      status: "fault", error: { code: "TARGET_EXISTS", write_outcome: "not_started" },
    });
    expect(await readFile(source, "utf8")).toBe("candidate");
    expect(await readFile(target, "utf8")).toBe("existing");
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
  });

  it("发布后清理源失败时返回不确定，新入口保留完整字节", async () => {
    hooks.beforeUnlink = () => { throw Object.assign(new Error("Injected unlink failure"), { code: "EPERM" }); };
    expect(backend.publishCreateOnly(paths)).toMatchObject({
      status: "fault", error: { code: "PLATFORM_ERROR", platform_code: "EPERM", write_outcome: "uncertain" },
    });
    expect(backend.status()).toEqual({ invalidated: true, held_handles: 0 });
    expect(await readFile(source, "utf8")).toBe("candidate");
    expect(await readFile(target, "utf8")).toBe("candidate");
  });

  it("核对源文件遇到已知读取故障时目标保持缺失，随后仍可发布", async () => {
    const bytes = Buffer.from("candidate");
    const expected = { byte_length: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const checked = parsePublicationPaths(".candidate", "manifest.json", expected);
    hooks.beforeRead = () => { throw Object.assign(new Error("Injected read failure"), { code: "EIO" }); };
    expect(backend.publishCreateOnly(checked)).toMatchObject({
      status: "fault", error: { code: "PLATFORM_ERROR", platform_code: "EIO", write_outcome: "not_started" },
    });
    expect(await readFile(source, "utf8")).toBe("candidate");
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
    hooks.beforeRead = undefined;
    value(backend.publishCreateOnly(checked));
    await expect(readFile(source)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(target)).toEqual(bytes);
  });
});
