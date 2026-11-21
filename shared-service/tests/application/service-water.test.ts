import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceOperation, SupportedPlan } from "../../../contracts/src/service-requests.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { WaterLifecycleOperation } from "../../../contracts/src/water-lifecycle-commit.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { WaterDriver } from "../../src/application/tasks/transfer/water-driver.js";
import { WaterExecutionCode, WaterExecutionStatus } from "../../src/application/tasks/transfer/water-execution.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

const input = { move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: { "0": 0 }, confirm: true } as const;
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
async function setup(empty = true) {
  const env = await waterPositionRuntime(true, { device_only: true, water_entry: true, prepare_valve: true, empty_syringe: empty, syringe_position: empty ? 0 : 100 });
  const instance = env.options.service_instance_id, entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: new Date().toISOString() });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const factory = vi.fn((candidate: Parameters<NonNullable<ServiceApplicationOptions["water_factory"]>>[0]) => new WaterDriver({ ...env.options, store: candidate.store, next_id: randomUUID }));
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: null, admission: new RequestAdmission(instance), store: env.writer,
    authorize: (principal, capability) => authority.authorize(principal, capability), validateCurrentIdentity: principal => authority.validateCurrentIdentity(principal),
    uuid: randomUUID, clock: { now: Date.now, monotonicNow: () => performance.now(), sleep: ms => new Promise(resolve => { setTimeout(resolve, ms); }) },
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: env.input.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }),
    context: () => ({ device: env.writer.readDevice(env.input.device.entity_id)!, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleWater], water_factory: factory };
  const app = new ServiceApplication(options), request = (purpose: ClientPurpose = ClientPurpose.Management, request_id = randomUUID()) => ({
    service_instance_id: instance, request_id, principal: { purpose, session_id: fixtureId(802), credential_version: 1 } });
  let pending: Promise<void> | null = null, heartbeatFailure: unknown = null;
  const heartbeat = setInterval(() => { if (pending !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
    pending = env.command({ operation: NativeOperation.Ping, params: {} }).then(() => {}).catch((error: unknown) => { heartbeatFailure = error; }).finally(() => { pending = null; }); }, 500);
  const close = async () => { await app.drain(); clearInterval(heartbeat); await pending; await env.port.close();
    if (heartbeatFailure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw heartbeatFailure; };
  return { ...env, app, factory, options, request, close };
}
type Environment = Awaited<ReturnType<typeof setup>>;
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function taskId(result: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result)); return result.record.task_id;
}

describe("单加水服务受理", { timeout: 60000 }, () => {
  it.each([true, false])("受理后原子启动并完成加水，全部实体重放一致（空针筒=%s）", async empty => {
    const env = await setup(empty);
    try {
      const accepted = await env.app.submit(ServiceOperation.TaskSubmit, env.request(), input), id = taskId(accepted);
      expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } }); await env.app.drain();
      const task = env.writer.readTask(id)!; expect(task.value.status).toBe(TaskStatus.Succeeded); expect(task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" });
      const log = records(env), phases = log.filter(record => record.event_type === JournalEventType.WaterLifecycleCommitted);
      expect(phases[0].payload.changes[0]).toMatchObject({ expected_version: 1, replacement: { version: 2, value: { status: TaskStatus.Running, task_version: 2, progress_seq: 1 } } });
      expect(phases[0].payload.changes[0].replacement.value.started_at).toBeTruthy(); expect(env.factory).toHaveBeenCalledTimes(1);
      const source = new SimulationJournalReplay(2); for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
      expect(source.readTask(id)).toEqual(task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
      for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
      expect(await env.app.query(ServiceOperation.TaskGet, env.request().principal, { task_id: id })).toMatchObject({ status: QueryStatus.Ok, data: { status: TaskStatus.Succeeded, execution_blocked: null } });
    } finally { await env.close(); }
  });
  it("受理刷盘前不启动工厂或发送设备命令", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1).event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      const pending = env.app.submit(ServiceOperation.TaskSubmit, env.request(), input); await Promise.race([entered.promise, pending.then(result => { taskId(result); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      released.release(); taskId(await pending); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(1);
    } finally { released.release(); await env.close(); }
  });
  it("同请求去重，跨用途共享名额，完成后可受理下一次加水", async () => {
    const env = await setup(), started = gate(), original = env.port.submit.bind(env.port);
    vi.spyOn(env.port, "submit").mockImplementation(descriptor => { if (descriptor.command.operation === NativeOperation.Valve) started.release(); return original(descriptor); });
    try {
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await started.promise;
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate, record: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
      expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: "EXPERIMENT_BUSY" } });
      expect(await env.app.query(ServiceOperation.TaskGet, env.request().principal, { task_id: id })).toMatchObject({ status: QueryStatus.Ok, data: { status: TaskStatus.Running } });
      await env.app.drain(); taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(2);
    } finally { await env.close(); }
  });
  it("默认能力、缺失工厂及未知余量均在登记前拒绝", async () => {
    const env = await setup(), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const { supported_plans: _supported, ...defaults } = env.options;
      expect(await new ServiceApplication(defaults).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: "UNSUPPORTED_ACTION" } });
      const { water_factory: _factory, ...missing } = env.options;
      expect(await new ServiceApplication(missing).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: "PRECONDITION_FAILED" } });
      const app = new ServiceApplication({ ...env.options, context(task) { const current = env.options.context(task), path = current.device.value.liquid_path;
        return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...path, knowledge: StateCertainty.Unknown,
          syringe_contents: { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], candidate: null, device_state_version: current.device.value.device_state_version, unknown_reason: PhysicalUnknownReason.OperationUnknown } } } } }; } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: "PRECONDITION_FAILED" } });
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });
  it("首次准备同步失败保留accepted任务及开始时间空值", async () => {
    const env = await setup();
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1).payload.operation === WaterLifecycleOperation.PrepareIntake) env.files.syncFault = fault; };
      const id = taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), input)); await env.app.drain();
      expect(env.writer.readTask(id)?.value).toMatchObject({ status: TaskStatus.Accepted, started_at: null, progress: null, task_version: 1 });
      expect(await env.app.query(ServiceOperation.TaskGet, env.request().principal, { task_id: id })).toMatchObject({ data: { execution_blocked: WaterExecutionCode.LifecycleNotDurable } });
    } finally { await env.close(); }
  });
  it("设备结算同步失败保留在途、库存占用和已受理请求", async () => {
    const env = await setup(), request = env.request();
    try {
      env.files.beforeSync = async () => { const record = records(env).at(-1); if (record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      const accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await env.app.drain();
      expect(env.writer.readTask(id)?.value.inflight_unit).not.toBeNull(); expect(env.writer.readInventory(fixtureId(43))?.value.reserved).toEqual({ numerator: "2500", denominator: "1" });
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running, execution_blocked: WaterPumpExecutionCode.SettleNotDurable } });
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
    } finally { await env.close(); }
  });
  it("后台阻塞保留实验名额，原工厂不重发", async () => {
    const env = await setup(), execute = vi.fn(async () => ({ status: WaterExecutionStatus.Blocked, code: WaterExecutionCode.ExecutionFailed } as const));
    const app = new ServiceApplication({ ...env.options, water_factory: () => ({ execute }) });
    try {
      const request = env.request(), id = taskId(await app.submit(ServiceOperation.TaskSubmit, request, input)); await app.drain();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { execution_blocked: WaterExecutionCode.ExecutionFailed } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: "EXPERIMENT_BUSY" } }); expect(execute).toHaveBeenCalledTimes(1);
    } finally { await app.drain(); await env.close(); }
  });
});
