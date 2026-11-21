import { RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { RuntimeAcquireStatus, FileStatus } from "../../src/ports/platform.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实文件 Worker 只读会话", () => {
  it("多段Unicode文件顺序读取、偏移EOF和正常关闭，主线程保持响应", async () => {
    const runtime = await mkdtemp(join(tmpdir(), "at-read-worker-"));
    await mkdir(join(runtime, "样品"));
    await writeFile(join(runtime, "样品", "结果.bin"), "abcdef");
    const ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    let session: RuntimeFileSession | undefined, ticks = 0;
    const pulse = setInterval(() => { ticks += 1; }, 1);
    try {
      const started = await startRuntimeFileSession({ ownership, lease: acquired.lease, worker_entry });
      if (started.status !== FileStatus.Ok) throw new Error(JSON.stringify(started.error));
      session = started.value;
      expect("ensureDirectory" in session).toBe(false);
      expect((await ownership.release(acquired.lease)).status).toBe("platform_error");
      const opened = await session.open("样品\\结果.bin");
      if (opened.status !== FileStatus.Ok) throw new Error(JSON.stringify(opened.error));
      const [first, second] = await Promise.all([
        session.read(opened.value, { offset: 0, max_bytes: 3 }),
        session.read(opened.value, { offset: 3, max_bytes: 1024 }),
      ]);
      if (first.status !== FileStatus.Ok || second.status !== FileStatus.Ok) throw new Error("读取功能未通过。");
      expect(Buffer.from(first.value.bytes).toString()).toBe("abc");
      expect(first.value.eof).toBe(false);
      expect(Buffer.from(second.value.bytes).toString()).toBe("def");
      expect(second.value.eof).toBe(true);
      expect(second.value.bytes.buffer.byteLength).toBe(3);
      expect((await session.close(opened.value)).status).toBe("ok");
      expect((await session.shutdown()).status).toBe("ok");
      expect(ticks).toBeGreaterThan(0);
    } finally {
      clearInterval(pulse);
      await session?.shutdown();
      const released = await ownership.release(acquired.lease);
      if (released.status === RuntimeReleaseStatus.Released) await rm(runtime, { recursive: true, force: true });
    }
  });

  it("读取边界拒绝非法路径与范围，关闭会话时关闭已打开文件", async () => {
    const runtime = await mkdtemp(join(tmpdir(), "at-read-worker-"));
    await writeFile(join(runtime, "data.bin"), "data");
    const ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    let session: RuntimeFileSession | undefined;
    try {
      const started = await startRuntimeFileSession({ ownership, lease: acquired.lease, worker_entry });
      if (started.status !== FileStatus.Ok) throw new Error(JSON.stringify(started.error));
      session = started.value;
      expect((await session.open("missing.bin")).status).toBe("fault");
      expect(await session.open("../outside.bin")).toMatchObject({ status: FileStatus.Fault, error: { code: "INVALID_RUNTIME_PATH" } });
      const opened = await session.open("data.bin");
      if (opened.status !== FileStatus.Ok) throw new Error(JSON.stringify(opened.error));
      expect(await session.read(opened.value, { offset: Number.MAX_SAFE_INTEGER, max_bytes: 4 }))
        .toMatchObject({ status: FileStatus.Fault, error: { code: "INVALID_READ_RANGE" } });
      const read = await session.read(opened.value, { offset: 0, max_bytes: 4 });
      if (read.status !== FileStatus.Ok) throw new Error(JSON.stringify(read.error));
      expect(Buffer.from(read.value.bytes).toString()).toBe("data");
      expect((await session.shutdown()).status).toBe("ok");
    } finally {
      await session?.shutdown();
      const released = await ownership.release(acquired.lease);
      if (session) expect(released.status).toBe("released");
      if (released.status === RuntimeReleaseStatus.Released) await rm(runtime, { recursive: true, force: true });
    }
  });
});
