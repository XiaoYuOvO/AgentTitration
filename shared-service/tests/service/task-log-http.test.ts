import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { TaskLogsResponseSchema } from "../../../contracts/src/service-http.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { FactDraftSchema } from "../../../contracts/src/device-observation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { taskLogHttpFixture } from "../fixtures/task-log-http.js";
import { taskLogFault } from "../fixtures/task-log.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

const validate = createValidator(TaskLogsResponseSchema);
function page(input: unknown) { const result = validate(input); if (!result.valid || !result.value.data) throw new Error("Task log page unavailable."); return result.value.data; }
function gate() { let release = () => {}; const promise = new Promise<void>(done => { release = done; }); return { promise, release: () => release() }; }
describe("任务日志应用与HTTP分页", () => {
  let env: Awaited<ReturnType<typeof taskLogHttpFixture>>;
  beforeEach(async () => { env = await taskLogHttpFixture(); });
  afterEach(async () => { await env?.close(); });
  it("已中断任务的HTTP日志按序分页，查询零业务写入", async () => {
    const before = Object.fromEntries(Object.entries(env.files.data).map(([path, bytes]) => [path, Buffer.from(bytes)])), path = `/v1/tasks/${env.task_id}/logs`;
    const first = await env.server.inject({ method: "GET", url: path, headers: env.headers() }); expect(first.statusCode).toBe(200);
    const one = page(first.json()); expect(one.items.map(entry => entry.record_seq)).toEqual([1]); expect(one.next_cursor).not.toBeNull();
    const last = await env.server.inject({ method: "GET", url: `${path}?cursor=${encodeURIComponent(one.next_cursor!)}`, headers: env.headers() });
    const two = page(last.json()); expect(two.items.map(entry => entry.record_seq)).toEqual([3]); expect(two.next_cursor).toBeNull();
    expect(two.items[0]?.event_type).toBe(JournalEventType.RecoveryCommitted); expect(two.through_record_seq).toBe(3);
    expect(env.files.data).toEqual(before); expect(env.commit).not.toHaveBeenCalled(); expect(env.files.handles.size).toBe(0);
  });
  it("游标篡改、任务用途凭据变更和新实例均拒绝", async () => {
    const first = await env.logs.read(env.principal(), { task_id: env.task_id, limit: 1 });
    if (first.status !== QueryStatus.Ok || !first.data.next_cursor) throw new Error("Cursor required.");
    const cursor = first.data.next_cursor;
    for (const [task_id, purpose, candidate] of [[env.task_id, ClientPurpose.Management, `${cursor}x`],
      [env.other_id, ClientPurpose.Management, cursor], [env.task_id, ClientPurpose.Mcp, cursor]] as const) {
      const response = await env.server.inject({ method: "GET", url: `/v1/tasks/${task_id}/logs?cursor=${encodeURIComponent(candidate)}`, headers: env.headers(purpose) });
      expect(response.statusCode).toBe(400); expect(response.json()).toMatchObject({ error: { code: ApiErrorCode.InvalidRequest } });
    }
    expect(await env.logs.read(env.principal(ClientPurpose.Management, 2), { task_id: env.task_id, cursor })).toMatchObject({ status: QueryStatus.Rejected, error: { code: ApiErrorCode.InvalidRequest } });
    expect(await env.createLogs(fixtureId(1299)).read(env.principal(), { task_id: env.task_id, cursor })).toMatchObject({ status: QueryStatus.Rejected, error: { code: ApiErrorCode.InvalidRequest } });
  });
  it("分页固定旧刷盘边界，新查询才读取追加记录", async () => {
    const first = await env.logs.read(env.principal(), { task_id: env.task_id });
    if (first.status !== QueryStatus.Ok || !first.data.next_cursor) throw new Error("Cursor required.");
    const fourth = env.codec.encode({ event_type: env.first.record.event_type, correlation: env.first.record.correlation, payload: env.first.record.payload }, {
      record_seq: 4, event_id: fixtureId(1250), recorded_at: "1970-01-01T00:00:04.000Z", service_instance_id: env.first.record.service_instance_id,
      segment_id: env.third.record.segment_id, prev_record_hash: env.third.record.record_hash });
    env.files.data["active.jsonl"] = Buffer.concat([env.files.data["active.jsonl"]!, fourth.bytes]);
    env.setCurrent({ durable_offset: env.files.data["active.jsonl"].length, through_record_seq: 4, through_record_hash: fourth.record.record_hash });
    const last = await env.logs.read(env.principal(), { task_id: env.task_id, cursor: first.data.next_cursor });
    expect(last).toMatchObject({ status: QueryStatus.Ok, data: { through_record_seq: 3, next_cursor: null } });
    if (last.status !== QueryStatus.Ok) throw new Error("Page required."); expect(last.data.items.map(entry => entry.record_seq)).toEqual([3]);
    const fresh = await env.logs.read(env.principal(), { task_id: env.task_id, limit: 20 });
    if (fresh.status !== QueryStatus.Ok) throw new Error("Page required."); expect(fresh.data.items.map(entry => entry.record_seq)).toEqual([1, 3, 4]);
  });
  it("认证、用途、任务与页参数先验证，读取故障返回503", async () => {
    const path = `/v1/tasks/${env.task_id}/logs`;
    expect((await env.server.inject({ method: "GET", url: path })).statusCode).toBe(401);
    expect((await env.server.inject({ method: "GET", url: path, headers: env.headers(ClientPurpose.Vision) })).statusCode).toBe(403);
    expect((await env.server.inject({ method: "GET", url: `/v1/tasks/${fixtureId(1298)}/logs`, headers: env.headers() })).statusCode).toBe(404);
    for (const limit of ["21", "1.5"]) expect((await env.server.inject({ method: "GET", url: `${path}?limit=${limit}`, headers: env.headers() })).statusCode).toBe(400);
    expect(env.files.opened).toBe(0);
    env.files.readFault = taskLogFault;
    const failed = await env.server.inject({ method: "GET", url: path, headers: env.headers() });
    expect(failed.statusCode).toBe(503); expect(failed.json()).toMatchObject({ error: { code: ApiErrorCode.StorageUnavailable } });
    expect(env.files.handles.size).toBe(0); expect(env.commit).not.toHaveBeenCalled();
  });
  it("异步读取期间任务可查询，凭据更新后不发布旧权限页面", async () => {
    const entered = gate(), released = gate(), app = new ServiceApplication({ ...env.options, task_logs: { async read(actor, input) {
      entered.release(); await released.promise; return env.logs.read(actor, input);
    } } });
    const pending = app.query(ServiceOperation.TaskLogsGet, env.principal(ClientPurpose.Mcp), { task_id: env.task_id }); await entered.promise;
    try {
      expect(await app.query(ServiceOperation.TaskGet, env.principal(), { task_id: env.task_id })).toMatchObject({ status: QueryStatus.Ok });
      env.authority.replace({ ...env.credentials, entries: { ...env.credentials.entries, mcp: { ...env.credentials.entries.mcp, credential_version: 2, token: "d".repeat(43) } } });
    } finally { released.release(); }
    expect(await pending).toMatchObject({ status: QueryStatus.Rejected, error: { code: ApiErrorCode.AuthInvalid } }); expect(env.commit).not.toHaveBeenCalled();
  });
  it("写入器刷盘前与同步失败后均保持原durable_offset", async () => {
    const files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec,
      service_instance_id: env.first.record.service_instance_id, segment_id: env.first.record.segment_id, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1 });
    const entered = gate(), released = gate(), checked = createValidator(FactDraftSchema)({ event_type: JournalEventType.DeviceObservation,
      correlation: env.first.record.correlation, payload: env.first.record.payload });
    if (!checked.valid) throw new Error("Fact draft required."); const draft = checked.value;
    files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = writer.recordFact(draft); await entered.promise;
    expect(files.bytes.length).toBeGreaterThan(0); expect(writer.status().durable_offset).toBe(0); released.release();
    expect((await pending).status).toBe(WriteStatus.Durable); const durable = writer.status().durable_offset; expect(durable).toBe(files.bytes.length);
    files.beforeSync = null; files.syncFault = taskLogFault;
    expect((await writer.recordFact(draft)).status).toBe(WriteStatus.StorageFault);
    expect(writer.status().durable_offset).toBe(durable); expect(files.bytes.length).toBeGreaterThan(durable);
  });
});
