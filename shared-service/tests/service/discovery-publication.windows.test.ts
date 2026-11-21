import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileSessionErrorCode, FileSessionOp, fileSessionFault } from "../../src/infrastructure/platform/file-session-protocol.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { StartupStatus } from "../../../contracts/src/runtime.js";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { FileStatus, PublicationStatus, RuntimeAcquireStatus, RuntimeReleaseStatus } from "../../src/ports/platform.js";
import type { FileResult, RuntimeLease } from "../../src/ports/platform.js";
import { WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import type { RuntimeWritableFileSession } from "../../src/infrastructure/platform/runtime-file-session.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { DiscoveryPublication } from "../../src/infrastructure/runtime/discovery-publication.js";
import { retireStaleDiscovery } from "../../src/infrastructure/runtime/stale-discovery-retirement.js";

const worker_entry = new URL("../../../dist/shared-service/src/infrastructure/platform/file-session-worker.js", import.meta.url);
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(JSON.stringify(result.error));
  return result.value;
}
const jsonLine = (input: unknown) => Buffer.from(`${canonicalJson(input)}\n`);
describe.skipIf(process.platform !== "win32" || process.arch !== "x64")("真实发现文件发布与撤销", () => {
  let root: string, ownership: WindowsRuntimeOwnership, lease: RuntimeLease, session: RuntimeWritableFileSession, server: Server, discovery: Discovery;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "at-discovery-publication-"));
    await mkdir(join(root, "discovery"));
    ownership = new WindowsRuntimeOwnership();
    const acquired = await ownership.acquire(root);
    if (acquired.status !== RuntimeAcquireStatus.Owned) throw new Error(acquired.message);
    lease = acquired.lease;
    session = value(await startRuntimeWritableFileSession({ ownership, lease, worker_entry }));
    server = createServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("监听端口不可用。");
    discovery = { schema_version: 1, service_instance_id: randomUUID(), host: "127.0.0.1", port: address.port,
      pid: process.pid, started_at: new Date().toISOString(), runtime_identity: lease.identity,
      api_version: "v1", protocol_version: "AT1", startup_status: StartupStatus.ReadOnly };
  });
  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    expect((await session.shutdown()).status).toBe(FileStatus.Ok);
    expect((await ownership.release(lease)).status).toBe(RuntimeReleaseStatus.Released);
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith("at-discovery-publication-")) throw new Error("测试目录超出预期范围。");
    await rm(target, { recursive: true, force: true });
  }, 30000);
  it("发布与原实例撤销成功，输入和公开副本不改变私存依据", async () => {
    const original = structuredClone(discovery), publication = new DiscoveryPublication(session, discovery);
    discovery.service_instance_id = randomUUID();
    const exposed = publication.discovery;
    exposed.service_instance_id = randomUUID(); exposed.port = 1;
    expect(await publication.publish()).toEqual({ status: "published", error: null });
    expect(await readFile(join(root, "discovery", "service.json"))).toEqual(jsonLine(original));
    expect(await publication.publish()).toMatchObject({ status: "unchanged", error: { code: "state_conflict" } });
    expect(await publication.retire()).toEqual({ status: "published", error: null });
    expect(publication.state).toBe("retired");
    await expect(readFile(join(root, "discovery", "service.json"))).rejects.toMatchObject({ code: "ENOENT" });
    const retired = join(root, "discovery", `.retired-${original.service_instance_id}.json`);
    expect(await readFile(retired)).toEqual(jsonLine(original));
    expect(await publication.retire()).toEqual({ status: "published", error: null });
    expect(await readFile(retired)).toEqual(jsonLine(original));
  });
  it("已有发现入口不覆盖，准备的候选保留", async () => {
    const original = jsonLine({ ...discovery, service_instance_id: randomUUID() });
    await writeFile(join(root, "discovery", "service.json"), original, { flag: "wx", flush: true });
    const publication = new DiscoveryPublication(session, discovery);
    expect(await publication.publish()).toMatchObject({ status: "unchanged", error: { code: "publication_failed", platform_fault: { code: "TARGET_EXISTS" } } });
    expect(await readFile(join(root, "discovery", "service.json"))).toEqual(original);
    expect((await readdir(join(root, "discovery"))).filter(name => name.startsWith(".candidate-"))).toHaveLength(1);
    expect(await publication.retire()).toMatchObject({ status: "unchanged", error: { code: "state_conflict" } });
  });
  it("入口已变为另一实例时，撤销拒绝移动原路径", async () => {
    const publication = new DiscoveryPublication(session, discovery);
    expect((await publication.publish()).status).toBe("published");
    const replacement = jsonLine({ ...discovery, service_instance_id: randomUUID() });
    await writeFile(join(root, "discovery", "service.json"), replacement, { flag: "w", flush: true });
    expect(await publication.retire()).toMatchObject({ status: "unchanged", error: { code: "publication_failed", platform_fault: { code: "SOURCE_CONTENT_MISMATCH" } } });
    expect(await readFile(join(root, "discovery", "service.json"))).toEqual(replacement);
    await expect(readFile(join(root, "discovery", `.retired-${discovery.service_instance_id}.json`))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("持锁启动忽略缺失入口，拒绝坏格式和外目录，合法旧字节退役后保持原值", async () => {
    expect(await retireStaleDiscovery(session, lease.identity)).toEqual({ status: "unchanged", error: null, retired_path: null });
    const path = join(root, "discovery", "service.json"), invalid = Buffer.from("invalid discovery\n");
    await writeFile(path, invalid, { flag: "wx", flush: true });
    expect(await retireStaleDiscovery(session, lease.identity)).toMatchObject({ status: "unchanged", error: { code: "invalid_discovery" } });
    expect(await readFile(path)).toEqual(invalid);
    const foreign = jsonLine({ ...discovery, runtime_identity: { ...discovery.runtime_identity, directory_file_id: "other-directory" } });
    await writeFile(path, foreign, { flag: "w", flush: true });
    expect(await retireStaleDiscovery(session, lease.identity)).toMatchObject({ status: "unchanged", error: { code: "directory_mismatch" } });
    expect(await readFile(path)).toEqual(foreign);
    const original = Buffer.from(`${JSON.stringify({ ...discovery, runtime_identity: { ...discovery.runtime_identity,
      canonical_path: discovery.runtime_identity.canonical_path.toLowerCase() } }, null, 2)}\r\n`);
    await writeFile(path, original, { flag: "w", flush: true });
    const retired = await retireStaleDiscovery(session, lease.identity);
    if (retired.status !== PublicationStatus.Published) throw new Error("Stale discovery was not retired.");
    expect(retired.retired_path).toMatch(/^discovery\/\.stale-/u);
    expect(await readFile(join(root, retired.retired_path))).toEqual(original);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("相同名称缺失状态码的后端失效不作为入口缺失，保留原读取故障", async () => {
    const error = fileSessionFault(FileSessionOp.Open, FileSessionErrorCode.BackendInvalidated, "File session invalidated.", "EIO");
    const publishCreateOnly = vi.fn(session.publishCreateOnly);
    const result = await retireStaleDiscovery({ ...session, open: async () => ({ status: FileStatus.Fault, error }), publishCreateOnly }, lease.identity);
    expect(result).toMatchObject({ status: "unchanged", error: { code: "read_failed", read_error: { platform_fault: error } } });
    expect(publishCreateOnly).not.toHaveBeenCalled();
  });
  it("旧入口读取后被替换时拒绝退役，保留替换字节", async () => {
    const original = jsonLine(discovery), replacement = jsonLine({ ...discovery, service_instance_id: randomUUID() });
    const path = join(root, "discovery", "service.json");
    await writeFile(path, original, { flag: "wx", flush: true });
    const result = await retireStaleDiscovery({ ...session, publishCreateOnly: async input => {
      await writeFile(path, replacement, { flag: "w", flush: true });
      return session.publishCreateOnly(input);
    } }, lease.identity);
    expect(result).toMatchObject({ status: "unchanged", error: { code: "publication_failed", platform_fault: { code: "SOURCE_CONTENT_MISMATCH" } } });
    expect(await readFile(path)).toEqual(replacement);
    expect((await readdir(join(root, "discovery"))).filter(name => name.startsWith(".stale-"))).toHaveLength(0);
  });
  it("发布后的重读失败保留入口，后续撤销拒绝执行", async () => {
    const publication = new DiscoveryPublication({ ...session, open: async path => path === "discovery/service.json"
      ? { status: FileStatus.Fault, error: { operation: "test", phase: "test", code: "INJECTED_READ_FAILURE", platform_code: null,
        message: "Injected read failure.", write_outcome: WriteOutcome.NotStarted } }
      : session.open(path) }, discovery);
    expect(await publication.publish()).toMatchObject({ status: "uncertain", error: { code: "readback_failed", read_error: { platform_fault: { code: "INJECTED_READ_FAILURE" } } } });
    expect(publication.state).toBe("uncertain");
    expect(await publication.retire()).toMatchObject({ status: "uncertain", error: { code: "state_conflict" } });
    expect(await readFile(join(root, "discovery", "service.json"))).toEqual(jsonLine(discovery));
  });
});
