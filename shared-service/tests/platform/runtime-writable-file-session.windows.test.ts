import { RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { FileStatus, RuntimeAcquireStatus, FileOpenMode } from "../../src/ports/platform.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";

function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实文件 Worker 追加会话", () => {
  let runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease | undefined, session: RuntimeWritableFileSession | undefined;
  beforeEach(async () => {
    lease = undefined; session = undefined;
    runtime = await mkdtemp(join(tmpdir(), "at-append-worker-"));
    await mkdir(join(runtime, "数据"));
    await writeFile(join(runtime, "existing.ndjson"), "old\n");
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  });
  afterEach(async () => {
    const drained = await session?.shutdown();
    const released = lease ? await ownership.release(lease) : undefined;
    if (drained?.status === FileStatus.Ok) expect(released?.status).toBe("released");
    if (released?.status === RuntimeReleaseStatus.Released) {
      if (dirname(resolve(runtime)) !== resolve(tmpdir()) || !basename(runtime).startsWith("at-append-worker-")) throw new Error("测试临时目录超出预期范围。");
      await rm(runtime, { recursive: true, force: true });
    }
  });

  it("创建后追加输入副本、同步并从真实文件重读", async () => {
    if (!session) throw new Error("追加会话尚未创建。");
    const file = value(await session.createExclusive("数据/journal.ndjson"));
    const original = "{\"n\":1}\n", bytes = Buffer.from(original);
    const predecessor = session.read(file, { offset: 0, max_bytes: 1 });
    const append = session.appendFull(file, { expected_offset: 0, bytes });
    bytes.fill(88);
    value(await predecessor);
    expect(value(await append)).toEqual({ start_offset: 0, end_offset: Buffer.byteLength(original) });
    value(await session.sync(file));
    const actual = value(await session.read(file, { offset: 0, max_bytes: 1024 }));
    expect(Buffer.from(actual.bytes).toString()).toBe(original);
    expect(actual.eof).toBe(true);
    value(await session.close(file));
    expect(await readFile(join(runtime, "数据", "journal.ndjson"), "utf8")).toBe(original);
  });

  it("既有文件不覆盖，偏移拒绝后按实际末尾继续追加", async () => {
    if (!session) throw new Error("追加会话尚未创建。");
    expect((await session.createExclusive("existing.ndjson")).status).toBe("fault");
    const file = value(await session.openExisting("existing.ndjson", FileOpenMode.Append));
    const bytes = Buffer.from("new\n");
    expect(await session.appendFull(file, { expected_offset: Number.MAX_SAFE_INTEGER, bytes }))
      .toMatchObject({ status: FileStatus.Fault, error: { code: "INVALID_APPEND" } });
    expect(await session.appendFull(file, { expected_offset: 0, bytes })).toMatchObject({ status: "fault", error: { write_outcome: "not_started" } });
    expect(Buffer.from(value(await session.read(file, { offset: 0, max_bytes: 1024 })).bytes).toString()).toBe("old\n");
    expect(value(await session.appendFull(file, { expected_offset: 4, bytes }))).toEqual({ start_offset: 4, end_offset: 8 });
    value(await session.sync(file));
    value(await session.close(file));
    expect(await readFile(join(runtime, "existing.ndjson"), "utf8")).toBe("old\nnew\n");
  });
});
