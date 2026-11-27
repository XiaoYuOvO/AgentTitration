import { journalRecords } from "../fixtures/journal-records.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { Board, DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { ServiceApplication, ServiceBlockedCode } from "../../src/application/service-application.js";
import { ServiceStartTaskCode } from "../../src/application/service-task-drivers.js";
import { StartupArmErrorCode } from "../../src/application/tasks/actions/startup-arm-transition.js";
import { StartupDriverCode, StartupDriverStatus } from "../../src/application/tasks/actions/startup-driver-execution.js";
import { StartupDriver } from "../../src/application/tasks/actions/startup-driver.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { serviceStartRuntime as setup } from "../fixtures/service-start.js";

const input = { move_list: [{ action: ActionType.Start }], confirm: true } as const;
const motionInput = { move_list: [{ action: ActionType.Start }, { action: ActionType.Wait, seconds: 0.001 }, { action: ActionType.Shake, cycles: 1 }], confirm: true } as const;
type Runtime = Awaited<ReturnType<typeof setup>>;
type Accepted = Awaited<ReturnType<ServiceApplication["submit"]>>;
function taskId(result: Accepted) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result));
  return result.record.task_id;
}
function records(env: Runtime) { return journalRecords(env.files.bytes); }
function taskRecords(env: Runtime, task_id: string) { return records(env).filter(record => record.correlation.task_id === task_id); }
function lifecycle(env: Runtime, task_id: string) {
  return taskRecords(env, task_id).filter(record => record.event_type === JournalEventType.StartupLifecycleCommitted);
}
function replay(env: Runtime, task_id: string) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(reader.readTask(task_id)).toEqual(env.writer.readTask(task_id));
  expect(reader.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
  for (const inventory of env.input.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function fixedResult(app: ServiceApplication, request: ReturnType<Runtime["request"]>, accepted: Accepted) {
  if (accepted.status === AdmissionStatus.Rejected) throw new Error("Accepted request required.");
  expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
    .toMatchObject({ data: accepted.record });
}
async function unarm(env: Runtime) {
  const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer,
    device_id: env.input.device.entity_id, snapshot_refs: env.deviceOptions.snapshot_refs });
  await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
  const before = env.writer.readDevice(env.input.device.entity_id)!;
  if (before.value.protocol_state_version === null) throw new Error("Protocol state required.");
  await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: before.value.protocol_state_version } });
  expect(env.writer.readDevice(before.entity_id)).toEqual(before);
  await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
  expect(env.writer.readDevice(before.entity_id)?.value).toMatchObject({ mode: MotionMode.Unarmed,
    armed: { knowledge: StateCertainty.Known, value: false } });
}
async function retained(env: Runtime, app: ServiceApplication, request: ReturnType<Runtime["request"]>, accepted: Accepted, prior: typeof input | typeof motionInput = input) {
  const id = taskId(accepted), bytes = Buffer.from(env.files.bytes), calls = env.factory.mock.calls.length;
  expect(env.writer.unfinishedTaskIds()).toEqual([id]);
  expect(await app.submit(ServiceOperation.TaskSubmit, request, prior)).toMatchObject({ status: AdmissionStatus.Duplicate });
  expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input))
    .toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code: ApiErrorCode.ExperimentBusy } });
  await fixedResult(app, request, accepted);
  expect(env.factory).toHaveBeenCalledTimes(calls); expect(env.files.bytes.equals(bytes)).toBe(true);
}
const syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected service Start inspection failure.", write_outcome: WriteOutcome.Uncertain };

describe("单Start服务受理与后台执行", { timeout: 30000 }, () => {
  it("Ready仅一次Inspect完成空预算，固定Accepted、去重、重放和新受理保持一致", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      const before = env.writer.readDevice(env.input.device.entity_id), inventories = env.input.inventories.map(value => env.writer.readInventory(value.entity_id));
      const submit = vi.spyOn(env.port, "submit"), request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      expect(accepted).toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: TaskStatus.Accepted, task_version: 1, progress_seq: 0 } } });
      await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Succeeded,
        budgets: [], execution_blocked: null, inflight_unit: null, pause: null, progress: { action: ActionType.Start,
          stage: StartupStage.Done, completed: true, required_resources: [], resource_index: 0, board_index: 0 } } });
      expect(lifecycle(env, id).map(record => record.payload.operation)).toEqual([StartupLifecycleOperation.Inspect]);
      expect(taskRecords(env, id).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(0);
      expect(submit).not.toHaveBeenCalled(); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(env.factory.mock.calls[0]![0].snapshot).toEqual(env.writer.readTask(id)!.value.snapshot);
      expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(before);
      expect(env.input.inventories.map(value => env.writer.readInventory(value.entity_id))).toEqual(inventories);
      await fixedResult(env.app, request, accepted);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(env.factory).toHaveBeenCalledTimes(1); replay(env, id);
      const next = taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input));
      expect(next).not.toBe(id); await env.app.drain();
      expect(env.writer.readTask(next)?.value.status).toBe(TaskStatus.Succeeded); expect(env.factory).toHaveBeenCalledTimes(2); replay(env, next);
    } finally { await env.close(); }
  });

  it("关闭运动许可后 Start 和等待无需设备单元", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); await unarm(env);
      const before = env.writer.readDevice(env.input.device.entity_id);
      const id = taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), {
        move_list: [{ action: ActionType.Start }, { action: ActionType.Wait, seconds: 0.001 }], confirm: true }));
      await env.app.drain();
      expect(env.writer.readTask(id)?.value).toMatchObject({ status: TaskStatus.Succeeded, action_index: 1 });
      expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(before);
      expect(taskRecords(env, id).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(0);
      replay(env, id);
    } finally { await env.close(); }
  });

  it.each([true, false])("缺少 RACK 参考时，普通暂停接受取消或取得人工参考后再恢复（cancel=%s）", async cancel => {
    const env = await setup(false), shutdown = new AbortController();
    const app = new ServiceApplication({ ...env.options, shutdown_signal: shutdown.signal });
    try {
      const id = taskId(await app.submit(ServiceOperation.TaskSubmit, env.request(), motionInput));
      await expect.poll(() => env.writer.readTask(id)?.value.status).toBe(TaskStatus.Paused);
      const paused = env.writer.readTask(id)!;
      expect(paused.value.pause).toMatchObject({ locked: false, reason: PauseReason.DeviceNotReady });
      const control = { task_id: id, expected_task_version: paused.value.task_version };
      expect(await app.controlTask(TaskCommitOperation.Resume, env.request(), control)).toMatchObject({ status: AdmissionStatus.Rejected });
      expect(taskRecords(env, id).filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(0);
      if (!cancel) await env.prepareRack();
      expect(await app.controlTask(cancel ? TaskCommitOperation.Cancel : TaskCommitOperation.Resume, env.request(), control)).toMatchObject({ status: AdmissionStatus.Accepted });
      await app.drain();
      expect(env.writer.readTask(id)?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
      replay(env, id);
    } finally { shutdown.abort(); await app.drain(); await env.close(); }
  });

  it("Start 只使能 RACK 所在板，复用真实参考并依次交接等待和振荡", async () => {
    const env = await setup(true);
    try {
      await env.pauseHeartbeat();
      const rackVersion = env.writer.peekDevice(env.input.device.entity_id)!.value.resources.RACK.resource_version;
      const id = taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), motionInput));
      await env.app.drain();
      const task = env.writer.readTask(id)!;
      const intents = taskRecords(env, id).filter(record => record.event_type === JournalEventType.SendIntent);
      expect(intents.map(record => record.payload.command.operation)).toEqual([NativeOperation.State, NativeOperation.Disarm, NativeOperation.Enable,
        NativeOperation.Arm, NativeOperation.RackMove, NativeOperation.RackMove]);
      expect(intents[0].payload.command.params).toEqual({ resource: DeviceResource.System });
      const stateFact = taskRecords(env, id).find(record => record.event_type === JournalEventType.DeviceObservation
        && record.correlation.operation_id === intents[0].correlation.operation_id && record.payload.observation.kind === ObservationKind.Terminal);
      expect(stateFact?.payload.observation.result).toMatchObject({ operation: NativeOperation.State, result_code: TerminalCode.Ok,
        payload: { active_count: 0, active_control_id: 0, active_id: 0, armed: true, mode: MotionMode.Idle, fault_code: "NONE" } });
      expect(intents[1].payload.command.params.state_version).toBe(stateFact!.payload.observation.result.payload.state_version);
      expect(intents[2].payload.command.params.board).toBe(Board.B2);
      const steps = lifecycle(env, id);
      expect(steps.map(record => record.payload.operation)).toEqual([StartupLifecycleOperation.ReservePreparation, StartupLifecycleOperation.SettlePreparation,
        StartupLifecycleOperation.ReservePreparation, StartupLifecycleOperation.SettlePreparation,
        StartupLifecycleOperation.ReservePreparation, StartupLifecycleOperation.SettlePreparation, StartupLifecycleOperation.ReserveArm,
        StartupLifecycleOperation.SettleArm, StartupLifecycleOperation.Inspect]);
      expect(steps[0].payload.changes[0].replacement.value.inflight_unit.unit_id).toBe(intents[0].payload.unit_id);
      expect(steps[1].payload.input_event_ids).toContain(stateFact!.event_id);
      expect(steps[1].record_seq).toBeLessThan(intents[1].record_seq);
      expect(steps.at(-1).payload.action_result.progress.dependency_versions.resource_versions.RACK).toBe(rackVersion);
      expect(task.value).toMatchObject({ status: TaskStatus.Succeeded, action_index: 2, inflight_unit: null });
      replay(env, id);
    } finally { await env.close(); }
  });

  it.each([false, true])("ARM 登记后在单元边界暂停或取消（cancel=%s）", async cancel => {
    const env = await setup(true), entered = gate(), released = gate(), shutdown = new AbortController();
    const app = new ServiceApplication({ ...env.options, shutdown_signal: shutdown.signal });
    env.factory.mockImplementation(candidate => new StartupDriver({ ...env.deviceOptions, store: candidate.store, recorder: {
      async recordRegistered(registered, correlation) {
        const result = await env.policy.recordRegistered(registered, correlation);
        entered.release();
        await released.promise;
        return result;
      },
      recordObservation: env.policy.recordObservation.bind(env.policy),
    } }));
    try {
      await env.pauseHeartbeat();
      await unarm(env);
      await new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer, device_id: env.input.device.entity_id, snapshot_refs: env.deviceOptions.snapshot_refs }).execute({ operation: NativeOperation.Enable, params: { board: Board.B2 } }, true);
      const id = taskId(await app.submit(ServiceOperation.TaskSubmit, env.request(), motionInput));
      await Promise.race([entered.promise, app.drain().then(() => { throw new Error("Expected ARM registration."); })]);
      const inFlight = env.writer.readTask(id)!;
      const request = (kind: TaskCommitOperation.Pause | TaskCommitOperation.Resume | TaskCommitOperation.Cancel, version: number) =>
        app.controlTask(kind, env.request(), { task_id: id, expected_task_version: version });
      const first = await request(cancel ? TaskCommitOperation.Cancel : TaskCommitOperation.Pause, inFlight.value.task_version);
      expect(first).toMatchObject({ status: AdmissionStatus.Accepted, record: { result: { status: cancel ? TaskStatus.Cancelling : TaskStatus.Pausing } } });
      released.release();
      if (!cancel) {
        await expect.poll(() => env.writer.readTask(id)?.value.status).toBe(TaskStatus.Paused);
        const paused = env.writer.readTask(id)!;
        expect(paused.value).toMatchObject({ inflight_unit: null, progress: { stage: StartupStage.Inspect } });
        expect(await request(TaskCommitOperation.Resume, paused.value.task_version)).toMatchObject({ status: AdmissionStatus.Accepted });
      }
      await app.drain();
      expect(env.writer.readTask(id)?.value.status).toBe(cancel ? TaskStatus.Cancelled : TaskStatus.Succeeded);
      expect(env.writer.readDevice(env.input.device.entity_id)?.value.armed).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(taskRecords(env, id).filter(record => record.event_type === JournalEventType.SendIntent).map(record => record.payload.command.operation)).toEqual(cancel ? [NativeOperation.Arm] : [NativeOperation.Arm, NativeOperation.RackMove, NativeOperation.RackMove]);
      const operations = [StartupLifecycleOperation.ReserveArm, StartupLifecycleOperation.SettleArm];
      if (!cancel) operations.push(StartupLifecycleOperation.Inspect);
      expect(lifecycle(env, id).map(record => record.payload.operation)).toEqual(operations);
      replay(env, id);
    } finally { released.release(); shutdown.abort(); try { await app.drain(); } finally { await env.close(); } }
  });

  it("TaskAccepted刷盘前零factory及零Native且无已发布任务，并发同请求只创建一次", async () => {
    const env = await setup(), entered = gate(), released = gate();
    let pending: ReturnType<ServiceApplication["submit"]> | undefined, duplicate: ReturnType<ServiceApplication["submit"]> | undefined;
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit"), request = env.request();
      env.files.beforeSync = async () => { if (records(env).at(-1)?.event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      pending = env.app.submit(ServiceOperation.TaskSubmit, request, input);
      await Promise.race([entered.promise, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      duplicate = env.app.submit(ServiceOperation.TaskSubmit, request, input);
      env.files.beforeSync = null; released.release();
      const accepted = await pending, id = taskId(accepted);
      expect(await duplicate).toMatchObject({ status: AdmissionStatus.Duplicate, record: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
      await env.app.drain(); await fixedResult(env.app, request, accepted);
      expect(env.factory).toHaveBeenCalledTimes(1); expect(submit).not.toHaveBeenCalled();
      expect(taskRecords(env, id).filter(record => record.event_type === JournalEventType.TaskAccepted)).toHaveLength(1);
      expect(lifecycle(env, id)).toHaveLength(1);
    } finally { env.files.beforeSync = null; released.release(); try { await pending; await duplicate; } finally { await env.close(); } }
  });

  it("缺少启动工厂时登记前拒绝且不占名额", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      const { start_factory: _factory, ...missing } = env.options;
      for (const [app, code] of [[new ServiceApplication(missing), ApiErrorCode.UnsupportedAction]] as const) {
        const request = env.request();
        expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code } });
        expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
          .toMatchObject({ error: { code: ApiErrorCode.NotFound } });
      }
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes.equals(bytes)).toBe(true);
      expect(env.writer.unfinishedTaskIds()).toEqual([]);
      taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), input)); await env.app.drain(); expect(env.factory).toHaveBeenCalledTimes(1);
    } finally { await env.close(); }
  });

  it("后台读取当前版本及原身份仅execute一次，跨用途共享名额且固定请求不再创建", async () => {
    const env = await setup(), entered = gate(), released = gate(), execute = vi.fn<StartupDriver["execute"]>();
    env.factory.mockImplementation(candidate => {
      const actor = new StartupDriver({ ...env.deviceOptions, store: candidate.store });
      execute.mockImplementation(async request => { entered.release(); await released.promise; return actor.execute(request); });
      return { execute };
    });
    try {
      await env.pauseHeartbeat(); const request = env.request(ClientPurpose.Mcp), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      await Promise.race([entered.promise, env.app.drain().then(() => { throw new Error("Expected gated Start driver."); })]);
      const task = env.writer.readTask(id)!;
      expect(task.value.status).toBe(TaskStatus.Accepted);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]![0]).toMatchObject({ task_id: id, expected_task_version: task.value.task_version,
        identity: { action_id: task.value.action_ids[0], action_index: 0, node_id: expect.any(String) }, correlation: { request_id: request.request_id } });
      const bytes = Buffer.from(env.files.bytes);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      expect(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Vision), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.PermissionDenied } });
      await fixedResult(env.app, request, accepted); expect(env.files.bytes.equals(bytes)).toBe(true);
      released.release(); await env.app.drain();
      expect(env.factory).toHaveBeenCalledTimes(1); expect(execute).toHaveBeenCalledTimes(1);
      expect(lifecycle(env, id)[0].payload.parent_node_id).toBe(execute.mock.calls[0]![0].identity.node_id);
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded);
    } finally { released.release(); await env.close(); }
  });

  it("factory返回真实Inspect Paused结果时保留暂停、TaskPaused及名额且不重复创建", async () => {
    const env = await setup(), execute = vi.fn<StartupDriver["execute"]>();
    env.factory.mockImplementation(candidate => {
      execute.mockImplementation(async request => {
        const task = candidate.store.readTask(request.task_id)!, device = candidate.store.readDevice(env.input.device.entity_id)!;
        const draft = prepareStartupInspectionCommit({ task, device, now_ms: env.current() }, { commit_id: randomUUID(), operation_id: randomUUID(),
          parent_node_id: request.identity.node_id, pause_id: randomUUID(), correlation: request.correlation });
        const saved = await candidate.store.commit(draft);
        if (saved.status !== WriteStatus.Durable) throw new Error("Durable paused inspection required.");
        return { status: StartupDriverStatus.Paused, task: candidate.store.readTask(request.task_id)!, receipt: saved.receipt };
      });
      return { execute };
    });
    try {
      await env.pauseHeartbeat(); await unarm(env); const before = env.writer.readDevice(env.input.device.entity_id), submit = vi.spyOn(env.port, "submit");
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, motionInput), id = taskId(accepted); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Paused,
        execution_blocked: ServiceStartTaskCode.TaskPaused, budgets: [], pause: { reason: PauseReason.DeviceNotReady, locked: false },
        progress: { stage: StartupStage.Inspect, completed: false } } });
      expect(lifecycle(env, id).map(record => record.payload.operation)).toEqual([StartupLifecycleOperation.Inspect]);
      expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(env.factory).toHaveBeenCalledTimes(1); expect(execute).toHaveBeenCalledTimes(1); await retained(env, env.app, request, accepted, motionInput); replay(env, id);
    } finally { await env.close(); }
  });

  it("Inspect刷盘失败保留Accepted原状态、原错误及固定结果，恢复可写也保留名额", async () => {
    const env = await setup(); let app: ServiceApplication | null = null, recovered = false;
    try {
      await env.pauseHeartbeat(); const before = env.writer.readDevice(env.input.device.entity_id), submit = vi.spyOn(env.port, "submit");
      app = new ServiceApplication({ ...env.options, storage: () => recovered ? { writable: true, storage_epoch: env.writer.status().storage_epoch } : env.options.storage() });
      env.files.beforeSync = async () => { const last = records(env).at(-1);
        if (last?.event_type === JournalEventType.StartupLifecycleCommitted && last.payload.operation === StartupLifecycleOperation.Inspect) env.files.syncFault = syncFault; };
      const request = env.request(), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await app.drain();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Accepted,
        execution_blocked: StartupDriverCode.InspectionNotDurable, progress: null, started_at: null, inflight_unit: null, budgets: [] } });
      expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(env.factory).toHaveBeenCalledTimes(1);
      recovered = true; await retained(env, app, request, accepted);
    } finally { env.files.beforeSync = null; try { await app?.drain(); } finally { await env.close(); } }
  });

  it.each([TerminalCode.Unknown, TerminalCode.Ok])("ARM的%s或错误成功mode保留未知许可、inflight、execution_blocked和名额", async code => {
    const env = await setup(true);
    env.factory.mockImplementation(candidate => new StartupDriver({ ...env.deviceOptions, store: candidate.store, recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy),
      recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Arm && observation.result.result_code === TerminalCode.Ok) {
          const result = observation.result;
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: code === TerminalCode.Unknown
            ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown }
            : { ...result, payload: { ...result.payload, mode: MotionMode.Hold } } } }, correlation);
        }
        return env.policy.recordObservation(evidence, correlation);
      },
    } }));
    try {
      await env.pauseHeartbeat(); await unarm(env);
      await new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer, device_id: env.input.device.entity_id, snapshot_refs: env.deviceOptions.snapshot_refs }).execute({ operation: NativeOperation.Enable, params: { board: Board.B2 } }, true);
      const before = env.writer.readDevice(env.input.device.entity_id)!, inventories = env.input.inventories.map(value => env.writer.readInventory(value.entity_id));
      const request = env.request(), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, motionInput), id = taskId(accepted); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        execution_blocked: StartupArmErrorCode.InvalidFact, budgets: [], inflight_unit: { operation_id: expect.any(String) },
        progress: { stage: StartupStage.Arm, completed: false, pending_unit_id: expect.any(String) } } });
      expect(lifecycle(env, id).map(record => record.payload.operation)).toEqual([StartupLifecycleOperation.ReserveArm]);
      const device = env.writer.readDevice(before.entity_id)!, log = taskRecords(env, id);
      expect(device.value.armed).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: false } });
      expect(device.value.resources).toEqual(before.value.resources); expect(device.value.liquid_path).toEqual(before.value.liquid_path);
      expect(env.input.inventories.map(value => env.writer.readInventory(value.entity_id))).toEqual(inventories);
      expect(log.filter(record => record.event_type === JournalEventType.SendIntent).map(record => record.payload.command.operation)).toEqual([NativeOperation.Arm]);
      expect(log.find(record => record.event_type === JournalEventType.DeviceObservation).payload.observation.result)
        .toMatchObject(code === TerminalCode.Unknown ? { result_code: TerminalCode.Unknown, effect: Effect.Unknown } : { result_code: TerminalCode.Ok, payload: { mode: MotionMode.Hold } });
      expect(env.factory).toHaveBeenCalledTimes(1); await retained(env, env.app, request, accepted, motionInput); replay(env, id);
    } finally { await env.close(); }
  });

  it("factory误报Succeeded但权威任务未终结时保留TaskNotTerminal及名额", async () => {
    const env = await setup(), execute = vi.fn<StartupDriver["execute"]>();
    env.factory.mockImplementation(candidate => {
      execute.mockImplementation(async request => {
        const receipt = env.writer.status().last_durable_boundary;
        if (receipt === null) throw new Error("Durable acceptance required.");
        return { status: StartupDriverStatus.Succeeded, task: candidate.store.readTask(request.task_id)!, receipt };
      });
      return { execute };
    });
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit"), request = env.request();
      const accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await env.app.drain();
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Accepted,
        execution_blocked: ServiceBlockedCode.TaskNotTerminal, progress: null, budgets: [] } });
      expect(lifecycle(env, id)).toHaveLength(0); expect(submit).not.toHaveBeenCalled(); expect(env.factory).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(1); await retained(env, env.app, request, accepted); replay(env, id);
    } finally { await env.close(); }
  });
});
