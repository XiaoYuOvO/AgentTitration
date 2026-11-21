import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { CleanDriverCode } from "../../src/application/tasks/cleaning/clean-driver-execution.js";
import { SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { ServiceCleanTaskCode } from "../../src/application/service-task-drivers.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { serviceCleanRuntime as setup } from "../fixtures/service-clean.js";

const input = { move_list: [{ action: ActionType.Clean, cycles: 2 }], confirm: true } as const;
type Runtime = Awaited<ReturnType<typeof setup>>;
function taskId(result: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result)); return result.record.task_id;
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function replay(env: Runtime, task_id: string) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(reader.readTask(task_id)).toEqual(env.writer.readTask(task_id)); expect(reader.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
  for (const inventory of env.input.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
describe("单独立清洗服务受理", { timeout: 60000 }, () => {
  it("Accepted完成两次清洗与父收尾，固定结果、精确库存、名额释放和重放一致", async () => {
    const env = await setup();
    try {
      expect(env.writer.unfinishedTaskIds()).toEqual([]); const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1, progress_seq: 0 } } }); await env.app.drain();
      expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Succeeded,
        progress: { action: ActionType.Clean, stage: CleanStage.Done, completed: true, cycle_index: 1, cycle_count: 2 }, budgets: [], execution_blocked: null } });
      const task = env.writer.readTask(id)!, device = env.writer.readDevice(env.input.device.entity_id)!;
      expect(device.value.resources.Z.position.value).toBe(0); expect(device.value.liquid_path).toMatchObject({ last_completed_action: { action: ActionType.Clean, action_id: task.value.action_ids[0] }, skip_basis: null });
      expect(env.writer.readInventory(task.value.snapshot.bindings.water_pump)?.value.remaining).toEqual({ numerator: "99685000", denominator: "1" });
      expect(env.writer.readInventory(task.value.snapshot.bindings.syringe_clean)?.value.remaining).toEqual({ numerator: "98000000", denominator: "1" }); replay(env, id);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
        .toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
      taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(2);
    } finally { await env.close(); }
  });
  it("原期限等待支持查询和提前醒来，去重与跨用途名额保持", async () => {
    const env = await setup(), entered = gate(), released = gate(); let app: ServiceApplication | null = null, early = true;
    const sleep = vi.fn(async (ms: number) => { if (early) { early = false; return; } entered.release(); await released.promise; await env.options.clock.sleep(ms); });
    try {
      app = new ServiceApplication({ ...env.options, clock: { ...env.options.clock, sleep } });
      const request = env.request(ClientPurpose.Mcp), id = taskId(await app.submit(ServiceOperation.TaskSubmit, request, input));
      await Promise.race([entered.promise, app.drain().then(() => { throw new Error("Expected clean deadline sleep."); })]);
      const task = env.writer.readTask(id)!, progress = task.value.progress; if (progress?.action !== ActionType.Clean) throw new Error("Clean required.");
      const deadline = progress.deadline_at;
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        progress: { stage: CleanStage.Settle, deadline_at: deadline }, execution_blocked: null } });
      expect(sleep.mock.calls.slice(0, 2)).toEqual([[73], [73]]);
      expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      released.release(); await app.drain(); expect(sleep).toHaveBeenCalledTimes(3); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded); replay(env, id);
    } finally { released.release(); await app?.drain(); await env.close(); }
  });
  it("受理同步前零工厂调用和零运动", async () => {
    const env = await setup(), entered = gate(), released = gate(); await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit");
    let pending: ReturnType<ServiceApplication["submit"]> | undefined;
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1)?.event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      pending = env.app.submit(ServiceOperation.TaskSubmit, env.request(), input);
      await Promise.race([entered.promise, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      env.files.beforeSync = null; released.release(); const id = taskId(await pending); await env.app.drain();
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded); expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel)).toHaveLength(2);
    } finally { released.release(); await pending; await env.close(); }
  });
  it("默认能力、缺失工厂和非空针筒在登记前拒绝且不占名额", async () => {
    const env = await setup(); await env.pauseHeartbeat(); const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const { supported_plans: _supported, ...defaults } = env.options, { clean_factory: _factory, ...missing } = env.options;
      expect(await new ServiceApplication(defaults).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.UnsupportedAction } });
      expect(await new ServiceApplication(missing).submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      const app = new ServiceApplication({ ...env.options, context(task) {
        const current = env.options.context(task), path = current.device.value.liquid_path; if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
        return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...path,
          syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "1", denominator: "1" }, source_id: null, batch_id: null } } } } } };
      } });
      const request = env.request(); expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.PreconditionFailed } });
      expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ error: { code: ApiErrorCode.NotFound } });
      expect(env.factory).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });
  it.each([false, true])("完成已发布后校验失败仍保留故障与名额，回执代次失配 %s", async receiptMismatch => {
    const env = await setup(); let publishedCompletion = false, app: ServiceApplication | null = null;
    try {
      app = new ServiceApplication({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        readDevice(id) { const device = env.writer.readDevice(id); return publishedCompletion && !receiptMismatch && device ? { ...device, version: device.version + 1 } : device; },
        async commit(draft) {
          const result = await env.writer.commit(draft);
          if (draft.event_type === JournalEventType.EffectCommitted && "operation" in draft.payload && draft.payload.operation === SimulationEffectOperation.CleanComplete
            && (result.status === WriteStatus.Durable || result.status === WriteStatus.AlreadyCommitted)) {
            publishedCompletion = true;
            if (receiptMismatch) return { ...result, receipt: { ...result.receipt, storage_epoch: result.receipt.storage_epoch + 1 } };
          }
          return result;
        },
      } });
      const request = env.request(), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await app.drain();
      expect(publishedCompletion).toBe(true);
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Succeeded,
        progress: { completed: true }, execution_blocked: receiptMismatch ? CleanDriverCode.StorageEpochChanged : CleanDriverCode.StateChanged } });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
        .toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record }); replay(env, id);
    } finally { await app?.drain(); await env.close(); }
  });
  it.each([SimulationEffectOperation.PositionAdvance, SimulationEffectOperation.CleanParallelPump, SimulationEffectOperation.CleanComplete])("%s 故障保留阶段、名额和受理结果", async operation => {
    const unknown = operation === SimulationEffectOperation.CleanParallelPump, env = await setup(unknown); await env.pauseHeartbeat();
    try {
      if (!unknown) env.files.beforeSync = async () => { if (records(env).at(-1)?.payload.operation === operation) env.files.throwSync = true; };
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await env.app.drain();
      const code = unknown ? PumpContextErrorCode.InvalidFact : operation === SimulationEffectOperation.PositionAdvance ? WaterPositionExecutionCode.AdvanceNotDurable : ServiceCleanTaskCode.CompletionNotDurable;
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: operation === SimulationEffectOperation.PositionAdvance ? TaskStatus.Accepted : TaskStatus.Running, execution_blocked: code } });
      if (unknown) { expect(env.writer.readTask(id)?.value).toMatchObject({ progress: { stage: CleanStage.ParallelDispense, completed: false }, inflight_unit: { unit_id: expect.any(String) } }); replay(env, id); }
      else if (operation === SimulationEffectOperation.PositionAdvance) expect(env.writer.readTask(id)?.value).toMatchObject({ started_at: null, progress: null });
      else expect(env.writer.readTask(id)?.value.progress).toMatchObject({ stage: CleanStage.Done, completed: false });
      expect(env.writer.unfinishedTaskIds()).toEqual([id]);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate }); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: unknown ? ApiErrorCode.ExperimentBusy : ApiErrorCode.StorageUnavailable } });
      expect(await env.app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
    } finally { await env.close(); }
  });
});
