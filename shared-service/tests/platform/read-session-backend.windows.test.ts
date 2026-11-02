import { FileStatus } from "../../src/ports/platform.js";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeDirectoryIdentity } from "../../../contracts/src/runtime.js";
import type { FileResult } from "../../src/ports/platform.js";
import { createReadSessionBackend } from "../../src/infrastructure/platform/read-session-backend.js";
import { createRuntimeWin32Api } from "../../src/infrastructure/platform/win32-runtime.js";

function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("同步只读文件会话后端", () => {
  let root: string;
  let identity: RuntimeDirectoryIdentity;
  let backend: ReturnType<typeof createReadSessionBackend>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-read-backend-"));
    const runtime = createRuntimeWin32Api();
    const directory = runtime.openDirectory(root);
    try {
      identity = runtime.inspectDirectory(directory).identity;
    } finally {
      runtime.close(directory);
    }
    backend = createReadSessionBackend(identity);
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
    expect(backend.ensureDirectory("child")).toMatchObject({ status: "fault", error: { code: "WRITE_NOT_ALLOWED", write_outcome: "not_started" } });
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
  });
  it("多段 Unicode 文件按偏移读取并关闭排空", async () => {
    await mkdir(join(root, "实验", "结果"), { recursive: true });
    await writeFile(join(root, "实验", "结果", "记录😀.bin"), Buffer.from([0, 128, 255, 10, 20, 30]));
    value(backend.start());
    const file = value(backend.open("实验\\结果/记录😀.bin"));
    const middle = value(backend.read(file, { offset: 2, max_bytes: 2 }));
    expect(middle).toEqual({ bytes: new Uint8Array([255, 10]), eof: false });
    expect(middle.bytes.buffer.byteLength).toBe(2);
    expect(value(backend.read(file, { offset: 4, max_bytes: 16 }))).toEqual({ bytes: new Uint8Array([20, 30]), eof: true });
    value(backend.close(file));
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
    const renamed = join(root, "moved");
    await rename(join(root, "实验"), renamed);
  });

  it("错误根身份拒绝启动，并清理已取得的根句柄", async () => {
    await writeFile(join(root, "file"), "original");
    backend = createReadSessionBackend({ ...identity, directory_file_id: `${identity.directory_file_id}-wrong` });
    expect(backend.start()).toMatchObject({ status: "fault", error: { code: "ROOT_IDENTITY_MISMATCH" } });
    expect(backend.open("file").status).toBe("fault");
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
    backend = createReadSessionBackend(identity);
    value(backend.start());
    value(backend.shutdown());
  });

  it.each(["../outside", "a".repeat(32_767)])("路径故障映射为会话码并保留根句柄 %#", (path) => {
    value(backend.start());
    expect(backend.open(path)).toMatchObject({
      status: "fault", error: { operation: "open", phase: "open", code: "INVALID_RUNTIME_PATH", write_outcome: "not_started" },
    });
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
  });

  it("不存在文件清理父链后仍能读取已有文件", async () => {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested", "exists"), "original");
    value(backend.start());
    expect(backend.open("nested/missing")).toMatchObject({ status: "fault", error: { platform_code: expect.any(Number) } });
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 1, retained_attempts: 0 });
    const file = value(backend.open("nested/exists"));
    expect(Buffer.from(value(backend.read(file, { offset: 0, max_bytes: 64 })).bytes).toString("utf8")).toBe("original");
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0, retained_attempts: 0 });
  });
});
