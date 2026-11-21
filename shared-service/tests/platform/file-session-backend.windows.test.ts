import { FileOpenMode, FileStatus } from "../../src/ports/platform.js";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeDirectoryIdentity } from "../../../contracts/src/runtime.js";
import type { FileResult } from "../../src/ports/platform.js";
import { createFileSessionBackend } from "../../src/infrastructure/platform/file-session-backend.js";
import { FileSessionPath } from "../../src/infrastructure/platform/file-session-paths.js";
import { createRuntimeWin32Api } from "../../src/infrastructure/platform/win32-runtime.js";

function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("同步只读文件会话后端", () => {
  let root: string;
  let identity: RuntimeDirectoryIdentity;
  let backend: ReturnType<typeof createFileSessionBackend>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-read-backend-"));
    const runtime = createRuntimeWin32Api();
    const directory = runtime.openDirectory(root);
    try {
      identity = runtime.inspectDirectory(directory).identity;
    } finally {
      runtime.close(directory);
    }
    backend = createFileSessionBackend(identity);
  });

  afterEach(async () => {
    value(backend.shutdown());
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-read-backend-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  it("只读后端在原生调用前拒绝目录准备", () => {
    value(backend.start());
    expect(backend.ensureDirectory(FileSessionPath.parse("child"))).toMatchObject({ status: "fault", error: { code: "WRITE_NOT_ALLOWED", write_outcome: "not_started" } });
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
  });
  it("多段 Unicode 文件按偏移读取并关闭排空", async () => {
    await mkdir(join(root, "实验", "结果"), { recursive: true });
    await writeFile(join(root, "实验", "结果", "记录😀.bin"), Buffer.from([0, 128, 255, 10, 20, 30]));
    value(backend.start());
    const file = value(backend.openExisting(FileSessionPath.parse("实验\\结果/记录😀.bin"), FileOpenMode.Read));
    const middle = value(backend.read(file, { offset: 2, max_bytes: 2 }));
    expect(middle).toEqual({ bytes: new Uint8Array([255, 10]), eof: false });
    expect(middle.bytes.buffer.byteLength).toBe(2);
    expect(value(backend.read(file, { offset: 4, max_bytes: 16 }))).toEqual({ bytes: new Uint8Array([20, 30]), eof: true });
    value(backend.close(file));
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
    const renamed = join(root, "moved");
    await rename(join(root, "实验"), renamed);
  });

  it("错误根身份拒绝启动，并清理已取得的根句柄", async () => {
    await writeFile(join(root, "file"), "original");
    backend = createFileSessionBackend({ ...identity, directory_file_id: `${identity.directory_file_id}-wrong` });
    expect(backend.start()).toMatchObject({ status: "fault", error: { code: "ROOT_IDENTITY_MISMATCH" } });
    expect(backend.openExisting(FileSessionPath.parse("file"), FileOpenMode.Read).status).toBe("fault");
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
    backend = createFileSessionBackend(identity);
    value(backend.start());
    value(backend.shutdown());
  });

  it("不存在文件清理父链后仍能读取已有文件", async () => {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested", "exists"), "original");
    value(backend.start());
    expect(backend.openExisting(FileSessionPath.parse("nested/missing"), FileOpenMode.Read)).toMatchObject({ status: "fault", error: { platform_code: "ENOENT" } });
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
    const file = value(backend.openExisting(FileSessionPath.parse("nested/exists"), FileOpenMode.Read));
    expect(Buffer.from(value(backend.read(file, { offset: 0, max_bytes: 64 })).bytes).toString("utf8")).toBe("original");
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
  });
});
