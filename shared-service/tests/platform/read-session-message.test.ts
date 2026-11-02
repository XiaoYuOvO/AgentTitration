import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeLease, FileResult } from "../../src/ports/platform.js";
import { FileStatus } from "../../src/ports/platform.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { FileSessionStatus, WindowsRuntimeOwnership } from "../../src/infrastructure/platform/runtime-ownership.js";
import type { FileSessionRegistration, FileSessionUpdate } from "../../src/infrastructure/platform/runtime-ownership.js";
import { startRuntimeAppendSession } from "../../src/infrastructure/platform/runtime-read-session.js";
import { ReadSessionErrorCode, ReadSessionOp, ReadSessionReplyKind, readSessionFault } from "../../src/infrastructure/platform/read-session-protocol.js";
import type { ReadSessionReply } from "../../src/infrastructure/platform/read-session-protocol.js";

const transport = vi.hoisted(() => ({
  generation: "", listeners: new Map<string, (...args: unknown[]) => void>(), send: vi.fn(),
}));
vi.mock("node:worker_threads", () => ({
  Worker: class {
    constructor(_entry: URL, options: { workerData: { generation: string } }) { transport.generation = options.workerData.generation; }
    on(event: string, listener: (...args: unknown[]) => void) { transport.listeners.set(event, listener); return this; }
    postMessage(request: unknown) { transport.send(request); }
  },
}));
class SessionOwnership extends WindowsRuntimeOwnership {
  override registerFileSession = vi.fn((): FileSessionRegistration => ({ status: FileSessionStatus.Registered, session: { id: Symbol() } }));
  override closeFileSession = vi.fn((): FileSessionUpdate => ({ status: FileSessionStatus.Closed, message: null }));
  override invalidateFileSession = vi.fn((): FileSessionUpdate => ({ status: FileSessionStatus.Invalidated, message: null }));
}
const lease: RuntimeLease = { id: Symbol(), identity: { canonical_path: "H:\\runtime", volume_id: "1", directory_file_id: "2" } };
function value<T>(result: FileResult<T>): T {
  if (result.status === FileStatus.Fault) throw new Error(result.error.message);
  return result.value;
}
function reply(request_id: number, kind: ReadSessionReplyKind, fields: Partial<ReadSessionReply> = {}): void {
  transport.listeners.get("message")?.({ version: 1, generation: transport.generation, request_id, kind, ...fields });
}
async function ready() {
  const ownership = new SessionOwnership();
  const started = startRuntimeAppendSession({ ownership, lease });
  reply(0, ReadSessionReplyKind.Ready);
  return { ownership, session: value(await started) };
}
function exit(): void { transport.listeners.get("exit")?.(0); }
async function shutdown(session: Awaited<ReturnType<typeof ready>>["session"]): Promise<void> {
  const done = session.shutdown();
  const request = transport.send.mock.lastCall?.[0];
  reply(request.request_id, ReadSessionReplyKind.Drained, { held_handles: 0, retained_attempts: 0 });
  exit();
  expect((await done).status).toBe(FileStatus.Ok);
}

beforeEach(() => { transport.listeners.clear(); transport.send.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); });
describe("文件客户端消息状态机", () => {
  it("目录准备接收专用回执，规范化路径且不登记文件句柄", async () => {
    const { ownership, session } = await ready();
    const prepared = session.ensureDirectory("journal\\publications");
    expect(transport.send.mock.lastCall?.[0]).toMatchObject({ op: ReadSessionOp.EnsureDirectory, path: "journal/publications" });
    reply(1, ReadSessionReplyKind.DirectoryReady);
    expect(await prepared).toEqual({ status: FileStatus.Ok, value: undefined });
    await shutdown(session);
    expect(ownership.closeFileSession).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])("目录准备的失配或迟到成功回执冻结会话，迟到=%s", async late => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { ownership, session } = await ready();
    const active = session.ensureDirectory("journal/publications"), queued = session.ensureDirectory("journal/next");
    if (late) now = 30001;
    reply(1, late ? ReadSessionReplyKind.DirectoryReady : ReadSessionReplyKind.Synced);
    expect(await active).toMatchObject({ status: FileStatus.Fault, error: { code: late ? "DEADLINE_EXCEEDED" : "PROTOCOL_ERROR", write_outcome: "uncertain" } });
    expect(await queued).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: "not_started" } });
    reply(1, ReadSessionReplyKind.DirectoryReady);
    expect(await session.ensureDirectory("journal/publications")).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: "not_started" } });
    expect(transport.send).toHaveBeenCalledTimes(1);
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
  });
  it("普通失败与成功完成后继续队列，并接受宽 Schema 的多余已知字段", async () => {
    const { ownership, session } = await ready();
    const missing = session.open("missing");
    const opened = session.open("exists");
    expect(transport.send).toHaveBeenCalledTimes(1);
    reply(1, ReadSessionReplyKind.Fault, { error: readSessionFault(ReadSessionOp.Open, ReadSessionErrorCode.PlatformError, "missing") });
    expect((await missing).status).toBe(FileStatus.Fault);
    expect(transport.send).toHaveBeenCalledTimes(2);
    reply(2, ReadSessionReplyKind.Opened, { file_id: 7, bytes: "extra", eof: false, start_offset: 1 });
    const handle = value(await opened);
    const first = session.read(handle, { offset: 0, max_bytes: 2 });
    const second = session.read(handle, { offset: 2, max_bytes: 2 });
    reply(3, ReadSessionReplyKind.Read, { bytes: new Uint8Array([1, 2]), eof: false, file_id: 8 });
    expect(value(await first)).toEqual({ bytes: new Uint8Array([1, 2]), eof: false });
    reply(4, ReadSessionReplyKind.Read, { bytes: new Uint8Array([3]), eof: true });
    expect(value(await second)).toEqual({ bytes: new Uint8Array([3]), eof: true });
    await shutdown(session);
    expect(ownership.closeFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.invalidateFileSession).not.toHaveBeenCalled();
  });

  it("首次发布映射既有目标与成功回执，保留顺序队列", async () => {
    const { ownership, session } = await ready();
    const input = { source_path: "journal\\.first", target_path: "journal\\manifest.json" };
    const expected_source = { byte_length: 100, sha256: "1".repeat(64) };
    const first = session.publishCreateOnly(input), next = session.publishCreateOnly({ source_path: "journal/.second", target_path: "journal/next.json", expected_source });
    input.source_path = "changed";
    expected_source.byte_length = 0; expected_source.sha256 = "0".repeat(64);
    expect(transport.send.mock.lastCall?.[0]).toMatchObject({ op: "publish_create_only", source_path: "journal/.first", target_path: "journal/manifest.json" });
    reply(1, ReadSessionReplyKind.Fault, { error: readSessionFault(ReadSessionOp.PublishCreateOnly, ReadSessionErrorCode.TargetExists, "exists") });
    expect(await first).toMatchObject({ status: "unchanged", error: { write_outcome: "not_started" } });
    expect(transport.send.mock.lastCall?.[0]).toMatchObject({ source_path: "journal/.second", expected_source: { byte_length: 100, sha256: "1".repeat(64) } });
    reply(2, ReadSessionReplyKind.Published);
    expect(await next).toEqual({ status: "published", error: null });
    await shutdown(session);
    expect(ownership.invalidateFileSession).not.toHaveBeenCalled();
  });

  it("首次发布回执失配时区分在途与排队变更并保留目录登记", async () => {
    const { ownership, session } = await ready();
    const active = session.publishCreateOnly({ source_path: "journal/.first", target_path: "journal/manifest.json" });
    const queued = session.publishCreateOnly({ source_path: "journal/.second", target_path: "journal/next.json" });
    reply(1, ReadSessionReplyKind.Synced);
    expect(await active).toMatchObject({ status: "uncertain", error: { write_outcome: "uncertain" } });
    expect(await queued).toMatchObject({ status: "unchanged", error: { write_outcome: "not_started" } });
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
  });

  it("超时回调尚未执行时也不派发过期的排队发布", async () => {
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const { ownership, session } = await ready();
    const active = session.open("busy"), queued = session.publishCreateOnly({ source_path: "journal/.first", target_path: "journal/manifest.json" });
    now = 30001;
    clock.mockReturnValueOnce(29999);
    reply(1, ReadSessionReplyKind.Opened, { file_id: 7 });
    expect((await active).status).toBe(FileStatus.Ok);
    expect(await queued).toMatchObject({ status: "unchanged", error: { code: "DEADLINE_EXCEEDED", write_outcome: "not_started" } });
    expect(transport.send).toHaveBeenCalledTimes(1);
    await shutdown(session);
    expect(ownership.invalidateFileSession).not.toHaveBeenCalled();
  });

  it("超时回调尚未执行时，迟到发布成功仍冻结在途变更", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { ownership, session } = await ready();
    const active = session.publishCreateOnly({ source_path: "journal/.first", target_path: "journal/manifest.json" });
    const queued = session.publishCreateOnly({ source_path: "journal/.second", target_path: "journal/next.json" });
    now = 30001;
    reply(1, ReadSessionReplyKind.Published);
    expect(await active).toMatchObject({ status: "uncertain", error: { code: "DEADLINE_EXCEEDED", write_outcome: "uncertain" } });
    expect(await queued).toMatchObject({ status: "unchanged", error: { write_outcome: "not_started" } });
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
  });

  it("迟到启动回执保留目录登记", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const ownership = new SessionOwnership(), started = startRuntimeAppendSession({ ownership, lease });
    now = 30001;
    reply(0, ReadSessionReplyKind.Ready);
    expect(await started).toMatchObject({ status: "fault", error: { code: "DEADLINE_EXCEEDED" } });
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
  });

  it("排空后迟到的进程退出不能解除目录登记", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { ownership, session } = await ready(), done = session.shutdown();
    now = 29999;
    reply(1, ReadSessionReplyKind.Drained, { held_handles: 0, retained_attempts: 0 });
    now = 30001;
    exit();
    expect(await done).toMatchObject({ status: "fault", error: { code: "DEADLINE_EXCEEDED" } });
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
  });

  it("启动失败仅在零句柄排空且退出后解除登记", async () => {
    const ownership = new SessionOwnership();
    const started = startRuntimeAppendSession({ ownership, lease });
    const error = readSessionFault(ReadSessionOp.Open, ReadSessionErrorCode.PlatformError, "startup");
    reply(0, ReadSessionReplyKind.Fault, { error });
    reply(0, ReadSessionReplyKind.Drained, { held_handles: 0, retained_attempts: 0 });
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
    exit();
    expect(await started).toEqual({ status: FileStatus.Fault, error });
    expect(ownership.closeFileSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: "缺少文件编号", fields: {} },
    { name: "代次错误", fields: { generation: "00000000-0000-4000-8000-000000000000" } },
    { name: "请求编号错误", fields: { request_id: 99 } },
  ])("$name 时失效并保留登记", async ({ fields }) => {
    const { ownership, session } = await ready();
    const opened = session.open("file");
    reply(1, ReadSessionReplyKind.Opened, fields);
    expect(await opened).toMatchObject({ status: FileStatus.Fault, error: { code: ReadSessionErrorCode.ProtocolError } });
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
    expect((await session.shutdown()).status).toBe(FileStatus.Fault);
  });

  it("追加复制输入并核对偏移，失效区分已派发和排队请求", async () => {
    const { ownership, session } = await ready();
    const creating = session.createExclusive("file");
    reply(1, ReadSessionReplyKind.Opened, { file_id: 1 });
    const handle = value(await creating);
    const bytes = new Uint8Array([1, 2]);
    const first = session.appendFull(handle, { expected_offset: 0, bytes });
    bytes[0] = 99;
    expect(transport.send.mock.lastCall?.[0].bytes).toEqual(new Uint8Array([1, 2]));
    reply(2, ReadSessionReplyKind.Appended, { start_offset: 0, end_offset: 2 });
    expect(value(await first)).toEqual({ start_offset: 0, end_offset: 2 });
    const active = session.appendFull(handle, { expected_offset: 2, bytes });
    const queued = session.sync(handle);
    reply(3, ReadSessionReplyKind.Appended, { start_offset: 2, end_offset: 3 });
    expect(await active).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: WriteOutcome.Uncertain } });
    expect(await queued).toMatchObject({ status: FileStatus.Fault, error: { write_outcome: WriteOutcome.NotStarted } });
    expect(transport.send).toHaveBeenCalledTimes(3);
    expect(ownership.closeFileSession).not.toHaveBeenCalled();
    expect(ownership.invalidateFileSession).toHaveBeenCalledTimes(1);
  });
});
