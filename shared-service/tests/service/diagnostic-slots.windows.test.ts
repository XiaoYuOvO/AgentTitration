import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { IncidentKind } from "../../../contracts/src/management-incidents.js";
import { FileStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { RuntimeManagementDiagnostics, savedManagementDiagnostics } from "../../src/infrastructure/runtime/management-diagnostics.js";
import { fixtureId } from "../fixtures/action-context.js";

describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("已停运行目录的补充诊断", () => {
  it("限制容量、跨实例保留旧事件，最新槽残缺时回读上一完整快照", async () => {
    const root = await mkdtemp(join(tmpdir(), "at-incident-slots-")), path = join(root, "diagnostics");
    await mkdir(path);
    const ownership = new WindowsRuntimeOwnership(), lock = await ownership.acquire(root);
    if (lock.status !== RuntimeAcquireStatus.Owned) throw new Error(lock.message);
    try {
      const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
      const opened = await startRuntimeWritableFileSession({ ownership, lease: lock.lease, worker_entry });
      if (opened.status !== FileStatus.Ok) throw new Error(opened.error.code);
      const files = opened.value, row = { kind: IncidentKind.Http, at: new Date().toISOString(), code: ApiErrorCode.PreconditionFailed,
        route: "/v1/tasks", status: 409, service_instance_id: fixtureId(2000) } as const;
      try {
        const first = await RuntimeManagementDiagnostics.open(files, () => null, () => [], fixtureId(2000));
        for (let k = 1; k <= 70; k++) first.record({ ...row, request_id: fixtureId(k) });
        await first.close();
        const second = await RuntimeManagementDiagnostics.open(files, () => null, () => [], fixtureId(2001));
        second.record({ ...row, request_id: fixtureId(71) }); await second.close();
        expect((await savedManagementDiagnostics(files))?.incidents.at(-1)).toMatchObject({ request_id: fixtureId(71) });
        const third = await RuntimeManagementDiagnostics.open(files, () => null, () => [], fixtureId(2002));
        third.record({ ...row, request_id: fixtureId(72) }); await third.close();
        expect((await savedManagementDiagnostics(files))?.revision).toBe(3);
        expect(await readdir(path)).toHaveLength(2);
        expect((await readFile(join(path, "incidents-0.json"))).length).toBeLessThan(128 * 1024);
        await writeFile(join(path, "incidents-1.json"), "{");
        const fallback = await savedManagementDiagnostics(files);
        expect(fallback).toMatchObject({ revision: 2, dropped: 7 });
        expect(fallback?.incidents).toHaveLength(64);
        expect(fallback?.incidents.at(-1)).toMatchObject({ request_id: fixtureId(71) });
      } finally { expect((await files.shutdown()).status).toBe(FileStatus.Ok); }
    } finally {
      expect((await ownership.release(lock.lease)).status).toBe(RuntimeReleaseStatus.Released);
      if (dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("at-incident-slots-")) throw new Error("测试目录超出预期范围。");
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
});
