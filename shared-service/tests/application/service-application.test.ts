import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { CommunicationState, MotionMode, ReferenceKind, CounterSource } from "../../../contracts/src/device-results.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { UvExecutionStatus, UvExecutionCode } from "../../src/application/tasks/actions/uv-task-executor.js";
import type { UvExecutionResult } from "../../src/application/tasks/actions/uv-task-executor.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { describe, expect, it, vi } from "vitest";
import type { Principal, RequestContext } from "../../../contracts/src/runtime.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const instance = fixtureId(801);
const principal = (purpose: Principal["purpose"]): Principal => ({ purpose, session_id: fixtureId(802), credential_version: 1 });
const request = (id: number, purpose: Principal["purpose"] = ClientPurpose.Management): RequestContext => ({
  service_instance_id: instance, request_id: fixtureId(id), principal: principal(purpose),
});
function scenario(uvEnabled = true) {
  const base = createActionContext(), files = new MemoryJournalFiles();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    service_instance_id: instance, segment_id: fixtureId(803), initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, enable_simulation_commits: true });
  vi.spyOn(writer, "peekInventory").mockImplementation(id => base.inventories.find(item => item.entity_id === id) ?? null);
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: "active", updated_at: "1970-01-01T00:00:00.000Z" });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const known = <T>(value: T) => ({ knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.OperatorDeclared as const,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null });
  const device = { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced as const,
    communication_generation: fixtureId(304), protocol_state_version: 4, armed: known(true), mode: MotionMode.Idle as const,
    resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
      position: known(0), board_position: known(0), counter_source: CounterSource.Command as const, stopped: known(true) } },
    capabilities: { ...base.device.value.capabilities, UV: known(true) } } };
  let id = 900, now = 1000, holdWait = true, accepting = true;
  const asleep = deferred<void>(), wake = deferred<void>(), terminal = deferred<Extract<UvExecutionResult, { status: UvExecutionStatus.Blocked }>>();
  const uuid = vi.fn(() => fixtureId(++id));
  const resources = vi.fn(() => ({ snapshot: base.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }));
  const execute = vi.fn(() => terminal.promise), uv_factory = vi.fn(() => ({ execute }));
  const app = new ServiceApplication({ service_instance_id: instance, initial_active_task_id: null,
    admission: new RequestAdmission(instance), store: writer, uuid, resources, ...(uvEnabled && { uv_factory }),
    authorize: (actor, capability) => authority.authorize(actor, capability),
    validateCurrentIdentity: (actor) => authority.validateCurrentIdentity(actor),
    storage: () => ({ writable: accepting && writer.status().fault === null, storage_epoch: writer.status().storage_epoch }),
    shutdown: { check: () => null, closeAdmission: () => { accepting = false; } },
    context: () => ({ device, inventories: base.inventories, facts: [] }),
    clock: { now: () => now, monotonicNow: () => now, async sleep(ms) {
      if (holdWait) { asleep.resolve(); await wake.promise; } now += ms;
    } } });
  return { app, writer, uuid, resources, execute, uv_factory, terminal, asleep,
    wake() { holdWait = false; wake.resolve(); } };
}

describe("服务应用准入与后台驱动", () => {
  it("同一修订按 MCP 用途只读试算，提交时复检，另一请求占用时给出原任务", async () => {
    const env = scenario(), plan = { move_list: [{ action: ActionType.Wait as const, seconds: 1 }] };
    const target = { revision: 7, mock: true, purpose: ClientPurpose.Mcp as const };
    const check = () => env.app.query(ServiceOperation.PlanPreflight, principal(ClientPurpose.Management), { ...plan, ...target });
    expect(await check()).toMatchObject({ status: "ok", data: { ...target, ready: true, issues: [] } });
    const accepted = await env.app.submit(ServiceOperation.TaskSubmit, request(942, ClientPurpose.Mcp), { ...plan, revision: 7, confirm: true });
    expect(accepted).toMatchObject({ status: AdmissionStatus.Accepted });
    expect(await check()).toMatchObject({ status: "ok", data: { ready: false, issues: [expect.objectContaining({ code: "EXPERIMENT_BUSY" })] } });
    env.wake(); await env.app.drain();
  });
  it("管理停机与任务提交共享串行边界，停机先受理时拒绝新任务", async () => {
    const env = scenario(), context = request(870), reason = "管理停机验收";
    const shuttingDown = env.app.shutdownService(context, reason);
    const task = env.app.submit(ServiceOperation.TaskSubmit, request(871), {
      move_list: [{ action: ActionType.Wait, seconds: 1 }], confirm: true,
    });
    const [stop, submit] = await Promise.all([shuttingDown, task]);
    expect(stop).toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: "accepted" } } });
    expect(submit).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: "STORAGE_UNAVAILABLE" } });
    expect(await env.app.shutdownService(context, reason)).toMatchObject({ status: AdmissionStatus.Duplicate });
  });
  it("仅装配等待时，受理前拒绝紫外动作", async () => {
    const env = scenario(false);
    expect(env.app.supportedActions).toEqual([ActionType.Wait]);
    expect(await env.app.submit(ServiceOperation.TaskSubmit, request(830), { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }], confirm: true }))
      .toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: "UNSUPPORTED_ACTION" } });
    expect(env.uuid).not.toHaveBeenCalled(); expect(env.resources).toHaveBeenCalledTimes(1); expect(env.uv_factory).not.toHaveBeenCalled();
  });
  it("同请求只创建一次且受理先于UV驱动结束，未知终态保留名额及原请求结果", async () => {
    const env = scenario(), input = { move_list: [{ action: ActionType.Uv, volume_ml: 0.00875 }], confirm: true } as const;
    const first = await env.app.submit(ServiceOperation.TaskSubmit, request(810), input);
    expect(first).toMatchObject({ status: "accepted", record: { status: "succeeded", result: { status: "accepted" } } });
    if (first.status === AdmissionStatus.Rejected || first.record.task_id === null) throw new Error("未受理任务。");
    const ids = env.uuid.mock.calls.length;
    expect(await env.app.submit(ServiceOperation.TaskSubmit, { ...request(810), principal: { ...principal(ClientPurpose.Management), session_id: fixtureId(899) } },
      { ...input, mock: true, initial_volumes_ml: {} })).toMatchObject({ status: "duplicate", record: first.record });
    expect(env.uuid).toHaveBeenCalledTimes(ids);
    expect(env.resources).toHaveBeenCalledTimes(1);
    expect(env.uv_factory).toHaveBeenCalledTimes(1);
    expect(env.execute).toHaveBeenCalledTimes(1);
    env.terminal.resolve({ status: UvExecutionStatus.Blocked, code: UvExecutionCode.DeviceTerminalUnavailable });
    await env.app.drain();
    expect(await env.app.query(ServiceOperation.TaskGet, principal(ClientPurpose.Management), { task_id: first.record.task_id })).toMatchObject({
      status: "ok", data: { status: "accepted", execution_blocked: "DEVICE_TERMINAL_UNAVAILABLE" } });
    expect(await env.app.query(ServiceOperation.RequestGet, principal(ClientPurpose.Management), { purpose: ClientPurpose.Management, request_id: fixtureId(810) }))
      .toEqual({ status: "ok", data: first.record });
    expect(await env.app.submit(ServiceOperation.TaskSubmit, request(811, ClientPurpose.Mcp), input)).toMatchObject({ status: "rejected",
      request_registered: false, error: { code: "EXPERIMENT_BUSY" } });
  });

  it("等待暂停保留截止时间，恢复复用原等待，取消释放名额", async () => {
    const env = scenario(), input = { move_list: [{ action: ActionType.Wait, seconds: 1 }], confirm: true } as const;
    const first = await env.app.submit(ServiceOperation.TaskSubmit, request(840), input);
    if (first.status === AdmissionStatus.Rejected || first.record.task_id === null) throw new Error("未受理等待任务。");
    const task_id = first.record.task_id;
    await env.asleep.promise;
    const waiting = env.writer.readTask(task_id)!.value;
    const controls = (purpose: ClientPurpose) => env.app.query(ServiceOperation.TaskGet, principal(purpose), { task_id });
    const idsBeforeQuery = env.uuid.mock.calls.length, durableBeforeQuery = env.writer.status().last_durable_boundary;
    expect(await controls(ClientPurpose.Mcp)).toMatchObject({ data: { allowed_operations: [TaskAllowedOperation.Pause, TaskAllowedOperation.Cancel] } });
    expect(await controls(ClientPurpose.Vision)).toMatchObject({ status: "rejected", error: { code: "PERMISSION_DENIED" } });
    expect(env.uuid.mock.calls.length).toBe(idsBeforeQuery);
    expect(env.writer.status().last_durable_boundary).toEqual(durableBeforeQuery);
    const pauseInput = { task_id, expected_task_version: waiting.task_version };
    const paused = await env.app.controlTask(TaskCommitOperation.Pause, request(841, ClientPurpose.Mcp), pauseInput);
    expect(paused).toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: TaskStatus.Paused } } });
    expect(await env.app.controlTask(TaskCommitOperation.Pause, request(841, ClientPurpose.Mcp), pauseInput))
      .toMatchObject({ status: AdmissionStatus.Duplicate });
    expect(await env.app.controlTask(TaskCommitOperation.Resume, request(842), pauseInput))
      .toMatchObject({ status: AdmissionStatus.Rejected, error: { code: "TASK_VERSION_CONFLICT" } });
    env.wake();
    expect(env.writer.readTask(task_id)?.value).toMatchObject({ status: TaskStatus.Paused, progress: waiting.progress });
    const current = env.writer.readTask(task_id)!.value;
    expect(await controls(ClientPurpose.Management)).toMatchObject({ data: { allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
    expect(await env.app.controlTask(TaskCommitOperation.Resume, request(843), { task_id, expected_task_version: current.task_version }))
      .toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: TaskStatus.Running } } });
    await env.app.drain();
    expect(env.writer.readTask(task_id)?.value).toMatchObject({ status: TaskStatus.Succeeded });

    const next = scenario(), accepted = await next.app.submit(ServiceOperation.TaskSubmit, request(844), input);
    if (accepted.status === AdmissionStatus.Rejected || !accepted.record.task_id) throw new Error("未受理待取消任务。");
    await next.asleep.promise;
    const active = next.writer.readTask(accepted.record.task_id)!.value;
    expect(await next.app.controlTask(TaskCommitOperation.Cancel, request(845), { task_id: active.task_id, expected_task_version: active.task_version }))
      .toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: TaskStatus.Cancelled } } });
    next.wake();
    await next.app.drain();
    expect(await next.app.submit(ServiceOperation.TaskSubmit, request(846), input)).toMatchObject({ status: AdmissionStatus.Accepted });
    await next.app.drain();
  });

  it("等待计时在串行边界外，跨用途共享名额，持久终态后可创建下一个任务", async () => {
    const env = scenario(), input = { move_list: [{ action: ActionType.Wait, seconds: 0.029 }], confirm: true } as const;
    const first = await env.app.submit(ServiceOperation.TaskSubmit, request(820), input);
    if (first.status === AdmissionStatus.Rejected || first.record.task_id === null) throw new Error("未受理等待任务。");
    await env.asleep.promise;
    expect(await env.app.query(ServiceOperation.TaskGet, principal(ClientPurpose.Mcp), { task_id: first.record.task_id })).toMatchObject({
      status: "ok", data: { status: "running", progress: { action: "wait", deadline_at: "1970-01-01T00:00:01.029Z" } } });
    expect(await env.app.submit(ServiceOperation.TaskSubmit, request(821, ClientPurpose.Mcp), input)).toMatchObject({ status: "rejected",
      error: { code: "EXPERIMENT_BUSY", details: { task_id: first.record.task_id } } });
    env.wake(); await env.app.drain();
    expect(env.writer.readTask(first.record.task_id)?.value.status).toBe("succeeded");
    expect(await env.app.submit(ServiceOperation.TaskSubmit, request(821, ClientPurpose.Mcp), input)).toMatchObject({ status: "accepted", record: { status: "succeeded" } });
    await env.app.drain();
    expect(env.uv_factory).not.toHaveBeenCalled();
  });
});
