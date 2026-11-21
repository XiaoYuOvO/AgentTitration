import { describe, expect, it, vi } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { serviceShakeRuntime as setup } from "../fixtures/service-shake.js";

const input = { move_list: [{ action: ActionType.Shake, cycles: 2 }], confirm: true } as const;
type Runtime = Awaited<ReturnType<typeof setup>>;
function taskId(result: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result)); return result.record.task_id;
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Runtime, task_id: string) { const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(reader.readTask(task_id)).toEqual(env.writer.readTask(task_id)); expect(reader.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
  for (const entry of env.input.inventories) expect(reader.readInventory(entry.entity_id)).toEqual(env.writer.readInventory(entry.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("单振荡服务受理与原期限继续", { timeout: 30000 }, () => {
  it("Accepted完成完整往返，固定创建结果、去重、名额释放和重放一致", async () => {
    const env = await setup();
    try {
      expect(env.writer.unfinishedTaskIds()).toEqual([]);
      const before = env.writer.readDevice(env.input.device.entity_id)!, request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } }); await env.app.drain();
      expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Succeeded,
        progress: { stage: ShakeStage.Done, completed: true, cycle_index: 2, origin_steps: 200 }, budgets: [], execution_blocked: null } });
      expect(env.writer.readDevice(before.entity_id)?.value.liquid_path).toEqual(before.value.liquid_path); replay(env, id);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
        .toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
      taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(2);
    } finally { await env.close(); }
  });
  it("原期限等待期间查询、去重和跨用途名额保持，原实例继续", async () => {
    const env = await setup(), entered = gate(), released = gate(); let app: ServiceApplication | null = null;
    const sleep = vi.fn(async (ms: number) => { entered.release(); await released.promise; await new Promise<void>(resolve => { setTimeout(resolve, ms + 1); }); });
    try {
      app = new ServiceApplication({ ...env.options, clock: { ...env.options.clock, sleep } });
      const request = env.request(ClientPurpose.Mcp), id = taskId(await app.submit(ServiceOperation.TaskSubmit, request, input));
      await Promise.race([entered.promise, app.drain().then(() => { throw new Error("Expected shake deadline sleep."); })]);
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        progress: { stage: ShakeStage.Dwell, deadline_at: expect.any(String) }, execution_blocked: null } });
      expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      released.release(); await app.drain(); expect(sleep).toHaveBeenCalledTimes(2); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded); replay(env, id);
    } finally { released.release(); await app?.drain(); await env.close(); }
  });
  it("受理同步前零工厂调用及零运动", async () => {
    const env = await setup(), entered = gate(), released = gate(); await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      const pending = env.app.submit(ServiceOperation.TaskSubmit, env.request(), input);
      await Promise.race([entered.promise, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      env.files.beforeSync = null; released.release(); taskId(await pending); await env.app.drain();
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.RackMove)).toHaveLength(4);
    } finally { released.release(); await env.close(); }
  });
  it("默认能力、缺失工厂及RACK前提不足均在登记前拒绝", async () => {
    const env = await setup(); await env.pauseHeartbeat(); const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const { supported_plans: _supported, ...defaults } = env.options, { shake_factory: _factory, ...missing } = env.options;
      expect(await new ServiceApplication(defaults).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected,
        request_registered: false, error: { code: ApiErrorCode.UnsupportedAction } });
      expect(await new ServiceApplication(missing).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected,
        request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      const app = new ServiceApplication({ ...env.options, context(task) {
        const current = env.options.context(task), capability = current.device.value.capabilities.RACK;
        if (capability.knowledge !== StateCertainty.Known) throw new Error("Known capability required.");
        return { ...current, device: { ...current.device, value: { ...current.device.value,
          capabilities: { ...current.device.value.capabilities, RACK: { ...capability, value: false } } } } };
      } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected,
        request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      expect(env.factory).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });
  it.each([false, true])("UNKNOWN %s或首个预留同步失败保留任务、名额与原受理结果", async unknown => {
    const env = await setup({ timeout_ms: unknown ? 1 : 60000 }); await env.pauseHeartbeat();
    try {
      if (!unknown) env.files.beforeSync = async () => { const last = records(env).at(-1);
        if (last?.payload.operation === SimulationEffectOperation.Position && last.payload.phase === EffectCommitPhase.Reserve) env.files.throwSync = true; };
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: unknown ? TaskStatus.Paused : TaskStatus.Accepted,
        pause: unknown ? { locked: true } : null,
        execution_blocked: unknown ? WaterPositionErrorCode.InvalidFact : WaterPositionExecutionCode.ReserveNotDurable } });
      if (unknown) { expect(env.writer.readTask(id)?.value.inflight_unit).not.toBeNull(); replay(env, id); }
      else expect(env.writer.readTask(id)?.value).toMatchObject({ started_at: null, progress: null });
      expect(env.writer.unfinishedTaskIds()).toEqual([id]);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected,
        error: { code: unknown ? ApiErrorCode.ExperimentBusy : ApiErrorCode.StorageUnavailable } });
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
        .toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
    } finally { await env.close(); }
  });
});
