import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { CandidatePreparations, CandidatePreparationStatus } from "../../src/infrastructure/persistence/candidate-file.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实 Worker 受控目录准备", () => {
  let root: string, runtime: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, session: RuntimeWritableFileSession;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-directory-session-")); runtime = join(root, "runtime");
    await mkdir(join(runtime, "journal"), { recursive: true });
    await writeFile(join(runtime, "journal", "original.jsonl"), "original\n");
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(runtime);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
  });
  afterEach(async () => {
    expect((await session.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-directory-session-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  it("准备发布及 Unicode 子目录，重复调用保留内容并可准备候选", async () => {
    expect(await session.ensureDirectory("journal\\publications")).toEqual({ status: FileStatus.Ok, value: undefined });
    expect(await readdir(join(runtime, "journal", "publications"))).toEqual([]);
    value(await session.ensureDirectory("journal/publications/样品😀"));
    const candidate = `journal/publications/.candidate-${randomUUID()}.json`, bytes = Buffer.from("{}\n");
    const prepared = await new CandidatePreparations(session).prepare(candidate, bytes);
    expect(prepared.status).toBe(CandidatePreparationStatus.Prepared);
    value(await session.ensureDirectory("journal/publications"));
    expect(await readFile(join(runtime, candidate))).toEqual(bytes);
    expect(await readFile(join(runtime, "journal", "original.jsonl"), "utf8")).toBe("original\n");
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.PlatformError);
  });
  it("既有文件、缺失父目录及非法路径拒绝后继续会话", async () => {
    for (const path of ["journal/original.jsonl", "missing/child", "../escape"]) {
      expect(await session.ensureDirectory(path)).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: "not_started" } });
    }
    value(await session.ensureDirectory("journal/publications"));
    expect(await readFile(join(runtime, "journal", "original.jsonl"), "utf8")).toBe("original\n");
    expect(await readdir(root)).toEqual(["runtime"]);
  });
  it("重解析祖先拒绝，不在外部目录创建子项", async () => {
    const outside = join(root, "outside"); await mkdir(outside);
    await writeFile(join(outside, "sentinel"), "outside");
    await symlink(outside, join(runtime, "journal", "link"), "junction");
    expect(await session.ensureDirectory("journal/link/child")).toMatchObject({ status: FileStatus.Fault,
      error: { code: "UNSAFE_PATH", write_outcome: "not_started" } });
    expect(await readdir(outside)).toEqual(["sentinel"]);
    expect(await readFile(join(outside, "sentinel"), "utf8")).toBe("outside");
    value(await session.ensureDirectory("journal/publications"));
  });
});
