import { FileOpenMode } from "../../src/ports/platform.js";
import { FileStatus } from "../../src/ports/platform.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileResult } from "../../src/ports/platform.js";
import { createFileSessionBackend } from "../../src/infrastructure/platform/file-session-backend.js";
import { FileSessionPath } from "../../src/infrastructure/platform/file-session-paths.js";
import { createRuntimeWin32Api } from "../../src/infrastructure/platform/win32-runtime.js";

function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}

const windowsX64 = process.platform === "win32" && process.arch === "x64";
describe.skipIf(!windowsX64)("文件创建、追加与同步", () => {
  let root: string;
  let backend: ReturnType<typeof createFileSessionBackend>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-write-backend-"));
    const runtime = createRuntimeWin32Api();
    const directory = runtime.openDirectory(root);
    try {
      backend = createFileSessionBackend(runtime.inspectDirectory(directory).identity, true);
    } finally {
      runtime.close(directory);
    }
    value(backend.start());
  });

  afterEach(async () => {
    value(backend.shutdown());
    if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-write-backend-")) {
      throw new Error("测试临时目录超出预期范围。");
    }
    await rm(root, { recursive: true, force: true });
  });

  it("创建多段 Unicode 文件后完整追加、同步并重新读取", async () => {
    await mkdir(join(root, "实验", "结果"), { recursive: true });
    const path = "实验/结果/记录😀.bin";
    const file = value(backend.createExclusive(FileSessionPath.parse(path)));
    expect(value(backend.appendFull(file, { expected_offset: 0, bytes: new Uint8Array([0, 128, 255, 10]) })))
      .toEqual({ start_offset: 0, end_offset: 4 });
    value(backend.sync(file));
    expect(value(backend.read(file, { offset: 1, max_bytes: 2 })).bytes).toEqual(new Uint8Array([128, 255]));
    expect(value(backend.appendFull(file, { expected_offset: 4, bytes: new Uint8Array([20, 30]) })))
      .toEqual({ start_offset: 4, end_offset: 6 });
    value(backend.sync(file));
    value(backend.close(file));
    const reopened = value(backend.openExisting(FileSessionPath.parse(path), FileOpenMode.Read));
    expect(value(backend.read(reopened, { offset: 0, max_bytes: 64 })))
      .toEqual({ bytes: new Uint8Array([0, 128, 255, 10, 20, 30]), eof: true });
    value(backend.close(reopened));
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
  });

  it("偏移错误保留既有字节，正确偏移继续追加已有文件", async () => {
    await writeFile(join(root, "existing.bin"), new Uint8Array([1, 2, 3]));
    const file = value(backend.openExisting(FileSessionPath.parse("existing.bin"), FileOpenMode.Append));
    expect(backend.appendFull(file, { expected_offset: 0, bytes: new Uint8Array([99]) }))
      .toMatchObject({ status: "fault", error: { code: "OffsetMismatch", write_outcome: "not_started" } });
    expect(backend.status().invalidated).toBe(false);
    expect(value(backend.read(file, { offset: 0, max_bytes: 64 })))
      .toEqual({ bytes: new Uint8Array([1, 2, 3]), eof: true });
    expect(value(backend.appendFull(file, { expected_offset: 3, bytes: new Uint8Array([4, 5]) })))
      .toEqual({ start_offset: 3, end_offset: 5 });
    value(backend.sync(file));
    value(backend.close(file));
    const reopened = value(backend.openExisting(FileSessionPath.parse("existing.bin"), FileOpenMode.Read));
    expect(value(backend.read(reopened, { offset: 0, max_bytes: 64 })))
      .toEqual({ bytes: new Uint8Array([1, 2, 3, 4, 5]), eof: true });
    value(backend.shutdown());
    expect(backend.status()).toEqual({ invalidated: false, held_handles: 0 });
  });
});
