import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { WaterPumpErrorCode } from "../../src/application/actions/water-pump-context.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { ServiceAddTaskCode } from "../../src/application/service-task-drivers.js";
import { AddDriver } from "../../src/application/tasks/add-driver.js";
import { AddIntakeErrorCode } from "../../src/application/tasks/add-intake-context.js";
import { AddExecutionCode } from "../../src/application/tasks/add-execution.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { serviceAddRuntime as setup } from "../fixtures/service-add.js";

const input = { move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 }, confirm: true } as const;
type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function taskId(result: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result)); return result.record.task_id;
}
function replay(env: Runtime, task_id: string) { const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(task_id)).toEqual(env.writer.readTask(task_id)); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id)); }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected service add failure.", write_outcome: WriteOutcome.Uncertain };
describe("单添加服务受理与后台继续", { timeout: 90000 }, () => {
  it("受理后完成原添加，固定创建结果、预算和完整重放一致", async () => {
    const env = await setup();
    try {
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } }); await env.app.drain();
      expect(env.writer.readTask(id)?.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { stage: AddStage.Done, completed: true } });
      expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ status: QueryStatus.Ok, data: { status: TaskStatus.Succeeded, execution_blocked: null } });
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9997500", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } }); replay(env, id);
      taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(2);
    } finally { await env.close(); }
  });
  it("前后清洗按原期限继续，等待期间查询、去重及跨用途名额可用", async () => {
    const env = await setup({ skip: false }), entered = gate(), released = gate(); let app: ServiceApplication | null = null;
    const sleep = vi.fn(async (ms: number) => { entered.release(); await released.promise; await new Promise<void>(resolve => { setTimeout(resolve, ms); }); });
    try {
      app = new ServiceApplication({ ...env.options, clock: { ...env.options.clock, sleep } });
      const request = env.request(ClientPurpose.Mcp), plan = { ...input, move_list: [{ ...input.move_list[0], post_clean_count: 2 }] }, accepted = await app.submit(ServiceOperation.TaskSubmit, request, plan), id = taskId(accepted);
      await Promise.race([entered.promise, app.drain().then(() => { throw new Error("Expected clean deadline sleep."); })]);
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running, progress: { stage: AddStage.PreClean } } });
      expect(await app.submit(ServiceOperation.TaskSubmit, request, plan)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      released.release(); await app.drain(); expect(sleep).toHaveBeenCalledTimes(3);
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded); expect(env.factory).toHaveBeenCalledTimes(1); replay(env, id);
    } finally { released.release(); await app?.drain(); await env.close(); }
  });
  it("受理刷盘前不调用工厂，任务和设备命令保持未发布", async () => {
    const env = await setup(), entered = gate(), released = gate(); await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      const pending = env.app.submit(ServiceOperation.TaskSubmit, env.request(), input);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      env.files.beforeSync = null; env.resumeHeartbeat(); released.release(); taskId(await pending); await env.app.drain();
    } finally { released.release(); await env.close(); }
  });
  it("默认能力、缺失工厂和检查暂停均在登记前拒绝", async () => {
    const env = await setup({ nonempty: true }); await env.pauseHeartbeat(); const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const { supported_plans: _supported, ...defaults } = env.options;
      expect(await new ServiceApplication(defaults).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.UnsupportedAction } });
      const { add_factory: _factory, ...missing } = env.options;
      expect(await new ServiceApplication(missing).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      const contents = createActionContext().device.value.liquid_path.syringe_contents; if (contents.knowledge !== PhysicalKnowledge.Unknown) throw new Error("Unknown required.");
      const app = new ServiceApplication({ ...env.options, context(task) { const current = env.options.context(task); return { ...current, device: { ...current.device,
        value: { ...current.device.value, liquid_path: { ...current.device.value.liquid_path, knowledge: PhysicalKnowledge.Unknown, syringe_contents: contents } } } }; } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      expect(env.factory).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });
  it("前置多循环在登记前拒绝", async () => {
    const env = await setup(); await env.pauseHeartbeat();
    try {
      const { content_hash: _hash, ...snapshot } = env.input.task.value.snapshot, content = { ...snapshot, actions: { ...snapshot.actions, pre_clean: { ...snapshot.actions.pre_clean, cycles: 2 } } };
      const app = new ServiceApplication({ ...env.options, resources: () => ({ ...env.options.resources(), snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } }),
        context(task) { const current = env.options.context(task); return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...current.device.value.liquid_path, skip_basis: null } } } }; } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      expect(env.factory).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });
  it("运行检查发现非空时保存暂停并保留名额和原受理结果", async () => {
    const env = await setup({ nonempty: true }); let app: ServiceApplication | null = null;
    try {
      app = new ServiceApplication({ ...env.options, context(task) { const current = env.options.context(task), path = current.device.value.liquid_path;
        if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known required.");
        return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...path,
          syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator: "0", denominator: "1" } } } } } } }; } });
      const request = env.request(), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await app.drain();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Paused, pause: { reason: PauseReason.PreconditionFailed, locked: false }, execution_blocked: ServiceAddTaskCode.TaskPaused } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record }); replay(env, id);
    } finally { await app?.drain(); await env.close(); }
  });
  it("库存不足时保留已完成批次、Source 任务和名额", async () => {
    const env = await setup({ partial_stock: true });
    try {
      const request = env.request(), id = taskId(await env.app.submit(ServiceOperation.TaskSubmit, request, input)); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        progress: { stage: AddStage.Source, delivered_steps: "50", batch_index: 1 }, budgets: [{ used_steps: "50", reserved_steps: "0" }], execution_blocked: AddIntakeErrorCode.PreconditionFailed } });
      expect(env.writer.readInventory(fixtureId(41))?.value.remaining).toEqual({ numerator: "0", denominator: "1" }); replay(env, id);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ error: { code: ApiErrorCode.ExperimentBusy } });
    } finally { await env.close(); }
  });
  it("检查提交写入失败保留 Accepted，原请求去重不重启工厂", async () => {
    const env = await setup();
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.payload.operation === AddLifecycleOperation.Inspect) env.files.syncFault = fault; };
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Accepted, started_at: null, execution_blocked: AddExecutionCode.LifecycleNotDurable } });
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
    } finally { await env.close(); }
  });
  it("UNKNOWN 药品取液保留库存占用、原受理结果和实验名额", async () => {
    const env = await setup(); let app: ServiceApplication | null = null;
    try {
      app = new ServiceApplication({ ...env.options, add_factory: candidate => new AddDriver({ ...env.deviceOptions, store: candidate.store, next_id: randomUUID,
        recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) { const observation = evidence.observation;
          if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove && observation.result.result_code === TerminalCode.Ok)
            return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
          return env.policy.recordObservation(evidence, correlation); } } }) });
      const request = env.request(), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await app.drain();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running, execution_blocked: WaterPumpErrorCode.InvalidFact, inflight_unit: { operation_id: expect.any(String) } } });
      expect(env.writer.readInventory(fixtureId(41))?.value.reserved).toEqual({ numerator: "2500", denominator: "1" });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ error: { code: ApiErrorCode.ExperimentBusy } });
      expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record }); replay(env, id);
    } finally { await app?.drain(); await env.close(); }
  });
});
