import { randomUUID } from "node:crypto";
import { createHttpService } from "../../src/service/http-service.js";
import { CredentialStatus, RequestStatus, StartupStatus } from "../../../contracts/src/runtime.js";
import { StorageStatus } from "../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { ServiceOperation } from "../../../contracts/src/service-requests.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { ServiceDropwiseTaskCode } from "../../src/application/service-task-drivers.js";
import { DropwiseDriver } from "../../src/application/tasks/transfer/dropwise-driver.js";
import { prepareDropwiseBoundaryControl } from "../../src/application/tasks/transfer/dropwise-clean-task-control.js";
import { DropwiseExecutionCode } from "../../src/application/tasks/transfer/dropwise-execution.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { serviceDropwiseRuntime as setup } from "../fixtures/service-dropwise.js";

const input = { move_list: [{ action: ActionType.Dropwise, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.000575,
  target_tube: 0, post_clean_count: 0 }], initial_volumes_ml: { "0": 0 }, confirm: true } as const;
const plan = (post_clean_count = 0) => ({ ...input, move_list: [{ ...input.move_list[0], post_clean_count }] });
type Runtime = Awaited<ReturnType<typeof setup>>;
function taskId(result: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  if (result.status === AdmissionStatus.Rejected || result.record.task_id === null) throw new Error(JSON.stringify(result));
  return result.record.task_id;
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function taskRecords(env: Runtime, task_id: string) { return records(env).filter(record => record.correlation.task_id === task_id); }
function lifecycle(env: Runtime, task_id: string, operation: DropwiseLifecycleOperation) {
  return taskRecords(env, task_id).filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === operation);
}
function replay(env: Runtime, task_id: string) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(reader.readTask(task_id)).toEqual(env.writer.readTask(task_id));
  expect(reader.readDevice(env.input.device.entity_id)).toEqual(env.writer.readDevice(env.input.device.entity_id));
  for (const inventory of env.input.inventories) expect(reader.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
async function checkPausedControls(env: Runtime, task_id: string) {
  const task = env.writer.readTask(task_id)!, reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(line + "\n"), env.segment);
  const boundary = reader.status().last_verified_boundary!;
  for (const [purpose, kind] of [[ClientPurpose.Management, TaskCommitOperation.Resume], [ClientPurpose.Vision, TaskCommitOperation.Cancel]] as const) {
    const draft = prepareDropwiseBoundaryControl(task, { kind, expected_task_version: task.value.task_version },
      { correlation: { purpose, session_id: randomUUID(), request_id: randomUUID(), operation_id: randomUUID() }, commit_id: randomUUID(), now_ms: env.current() });
    expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected);
    const { event_type, correlation, payload, ...fields } = draft;
    const entry = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
      record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: draft.commit_id,
      service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: task.value.updated_at });
    expect(() => reader.consumeLine(entry.bytes, env.segment)).toThrow();
    expect(reader.status().last_verified_boundary).toEqual(boundary);
  }
  expect(env.writer.readTask(task_id)).toEqual(task);
}
async function fixedResult(app: ServiceApplication, request: ReturnType<Runtime["request"]>, accepted: Awaited<ReturnType<ServiceApplication["submit"]>>) {
  expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id }))
    .toMatchObject({ data: accepted.status === AdmissionStatus.Rejected ? undefined : accepted.record });
}
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected service dropwise failure.", write_outcome: WriteOutcome.Uncertain };

describe("单滴加服务受理与后台继续", { timeout: 180000 }, () => {
  it.each([0, 2])("Accepted实际补23步并完成10份，后置清洗%s次及固定结果、名额和重放一致", async postCount => {
    const env = await setup();
    try {
      expect(env.writer.unfinishedTaskIds()).toEqual([]);
      const request = env.request(), submitted = plan(postCount), accepted = await env.app.submit(ServiceOperation.TaskSubmit, request, submitted), id = taskId(accepted);
      expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1, progress_seq: 0 } } });
      await env.app.drain(); await env.pauseHeartbeat();
      const task = env.writer.readTask(id)!, device = env.writer.readDevice(env.input.device.entity_id)!, log = taskRecords(env, id);
      expect(await env.app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Succeeded,
        execution_blocked: null, inflight_unit: null, budgets: [{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }],
        progress: { stage: DropwiseStage.Done, completed: true, delivered_steps: "23", portion_index: 9, portion_delivered_steps: "3" } } });
      expect(env.factory).toHaveBeenCalledTimes(1); expect(env.factory.mock.calls[0]![0].snapshot).toEqual(task.value.snapshot);
      const commands = log.filter(record => record.event_type === JournalEventType.SendIntent), pumps = commands.filter(record => record.payload.command.operation === NativeOperation.PumpMove);
      expect(pumps.filter(record => record.payload.command.params.delta_steps > 0).map(record => record.payload.command.params.delta_steps)).toEqual(postCount ? [23, 200000, 200000] : [23]);
      expect(pumps.filter(record => record.payload.command.params.delta_steps < 0).map(record => record.payload.command.params.delta_steps)).toEqual([-2, -2, -2, -3, -2, -2, -3, -2, -2, -3]);
      const portions = log.filter(record => record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Pump
        && record.payload.phase === EffectCommitPhase.Settle).map(record => record.payload.changes[0].replacement.value.progress.portion_index);
      expect(portions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const parallel = commands.filter(record => record.payload.command.operation === NativeOperation.Parallel);
      expect(parallel).toHaveLength(postCount);
      for (const command of parallel) expect(command.payload.command.params.members.map((member: { params: { delta_steps: number } }) => member.params.delta_steps)).toEqual([-200000, 100000]);
      expect(lifecycle(env, id, DropwiseLifecycleOperation.PrepareIntake)).toHaveLength(1);
      expect(lifecycle(env, id, DropwiseLifecycleOperation.ContinuePostClean)).toHaveLength(postCount ? 1 : 0);
      expect(lifecycle(env, id, DropwiseLifecycleOperation.Complete)).toHaveLength(1);
      if (postCount) expect(task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } });
      expect(device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(device.value.resources.SYRINGE.position.value).toBe(0); expect(device.value.resources.WATER.position.value).toBe(postCount ? 200000 : 0);
      expect(device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9999425", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(task.value.snapshot.bindings.water_pump).toBe(fixtureId(43)); expect(task.value.snapshot.bindings.syringe_clean).toBe(fixtureId(43));
      expect(env.writer.readInventory(fixtureId(43))?.value).toMatchObject({ remaining: { numerator: postCount ? "86500000" : "100000000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      await fixedResult(env.app, request, accepted);
      expect(await env.app.submit(ServiceOperation.TaskSubmit, request, submitted)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(env.factory).toHaveBeenCalledTimes(1); replay(env, id);
      const next = taskId(await env.app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), { move_list: [{ action: ActionType.Wait, seconds: 0.001 }], confirm: true }));
      await env.app.drain(); expect(env.writer.readTask(next)?.value.status).toBe(TaskStatus.Succeeded); expect(env.factory).toHaveBeenCalledTimes(1);
    } finally { await env.close(); }
  });

  it("滴加已知余液经管理 HTTP 声明恢复同一清洗节点，完成后续等待且可重放", async () => {
    const env = await setup({ same_source_residue: true }), shutdown = new AbortController();
    const app = new ServiceApplication({ ...env.options, shutdown_signal: shutdown.signal });
    const identity = { canonical_path: "H:/dropwise-fixture", volume_id: "volume", directory_file_id: "directory" };
    const server = await createHttpService({ application: app, authority: env.authority, service_instance_id: env.options.service_instance_id, runtime_identity: identity,
      snapshot: () => ({ schema_version: 1, runtime_identity: identity, startup_status: StartupStatus.Ready, storage_status: StorageStatus.Verified,
        storage_epoch: 1, device_ready: true, device_mode: DeviceMode.Simulated, hardware_verified: false,
        capabilities: { plan_preview: true, task_submit: true, task_read: true, request_read: true, supported_actions: [ActionType.Dropwise, ActionType.Wait] } }) });
    try {
      const request = env.request(), first = plan(1);
      const id = taskId(await app.submit(ServiceOperation.TaskSubmit, request, { ...first, move_list: [...first.move_list, { action: ActionType.Wait, seconds: 0.001 }] }));
      await Promise.race([vi.waitFor(() => expect(env.writer.peekTask(id)?.value.pause?.reason).toBe(PauseReason.ResidueRemaining), { timeout: 50000, interval: 100 }),
        app.drain().then(async () => { const view = await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id });
          throw new Error(JSON.stringify(view)); })]);
      const before = env.writer.readTask(id)!.value, device = env.writer.readDevice(env.input.device.entity_id)!.value;
      await checkPausedControls(env, id);
      const request_id = randomUUID(), pause_id = before.pause!.pause_id;
      const receipt = { service_instance_id: request.service_instance_id, expected_task_version: before.task_version, expected_plan_revision: before.plan_revision, pause_id };
      const disposition = { action_id: before.action_ids[0], authorization_source: "现场操作员", expected_device_state_version: device.device_state_version,
        syringe_volume_ml: 0, syringe_position_steps: 0, note: "已现场清空针筒" };
      expect(device.resources.SYRINGE.position.value).toBe(77);
      const post = (payload: object, token = "b") => server.inject({ method: "POST", url: `/v1/tasks/${id}/resume`, headers: { authorization: `Bearer ${token.repeat(43)}` },
        payload: { ...receipt, residue_disposition: disposition, request_id, ...payload } });
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { allowed_operations: expect.arrayContaining(["resume"]) } });
      expect((await post({}, "c")).statusCode).toBe(403);
      for (const patch of [{ pause_id: randomUUID() }, { residue_disposition: { ...disposition, action_id: randomUUID() } },
        { residue_disposition: { ...disposition, expected_device_state_version: device.device_state_version + 1 } },
        { residue_disposition: { ...disposition, authorization_source: " " } }, { residue_disposition: { ...disposition, syringe_position_steps: 1 } }]) {
        const rejected = await post({ ...patch, request_id: randomUUID() });
        expect(rejected.json()).toMatchObject({ request_registered: false, error: expect.any(Object) });
      }
      expect(env.writer.readTask(id)!.value).toEqual(before);
      const resumed = await post({});
      expect(resumed.json()).toMatchObject({ data: { result: { status: TaskStatus.Running } } });
      expect((await post({})).json()).toEqual(resumed.json());
      await app.drain(); await env.pauseHeartbeat();
      const [record] = lifecycle(env, id, DropwiseLifecycleOperation.DisposeResidue);
      expect(record).toMatchObject({ event_id: record.payload.commit_id, correlation: { purpose: ClientPurpose.Mcp, request_id, task_id: id, action_id: disposition.action_id },
        payload: { disposition, pause_id, input_event_ids: [expect.any(String)], changes: [{ replacement: { value: { budgets: before.budgets, progress: { delivered_steps: "23", clean_progress: { node_id: pause_id, stage: CleanStage.Inspect } } } } },
          { replacement: { value: { liquid_path: { syringe_contents: { value: { volume_nl: { numerator: "0", denominator: "1" } }, evidence_ids: [record.event_id] } } } } }] } });
      expect(lifecycle(env, id, DropwiseLifecycleOperation.DisposeResidue)).toHaveLength(1);
      expect(lifecycle(env, id, DropwiseLifecycleOperation.Complete)).toHaveLength(1);
      expect(env.writer.readTask(id)?.value).toMatchObject({ action_index: 1, status: TaskStatus.Succeeded, budgets: before.budgets, progress: { action: ActionType.Wait } });
      replay(env, id);
    } finally { shutdown.abort(); await app.drain(); await server.close(); await env.close(); }
  });

  it("滴加处置排队期间撤销授权会保留余液和暂停，当前凭据可读取原请求回执", async () => {
    const env = await setup({ same_source_residue: true, syringe_position: 23 }), shutdown = new AbortController();
    const app = new ServiceApplication({ ...env.options, shutdown_signal: shutdown.signal }), blocked = gate();
    let preceding: Promise<void> | undefined;
    try {
      const id = taskId(await app.submit(ServiceOperation.TaskSubmit, env.request(), plan(1)));
      await vi.waitFor(() => expect(env.writer.peekTask(id)?.value.pause?.reason).toBe(PauseReason.ResidueRemaining), { timeout: 50000, interval: 100 });
      await env.pauseHeartbeat();
      const task = env.writer.readTask(id)!, before = task.value, device = env.writer.readDevice(env.input.device.entity_id)!;
      expect(device.value.resources.SYRINGE.position.value).toBe(0);
      const request = env.request(), input = { task_id: id, pause_id: before.pause!.pause_id, expected_task_version: before.task_version,
        expected_plan_revision: before.plan_revision, residue_disposition: { action_id: before.action_ids[0]!, authorization_source: "现场操作员",
          expected_device_state_version: device.value.device_state_version, syringe_volume_ml: 0 as const, syringe_position_steps: 0, note: "已现场清空针筒" } };
      const entered = gate();
      env.files.beforeSync = async () => { entered.release(); await blocked.promise; };
      preceding = env.ping(); await entered.promise;
      const commit = vi.spyOn(env.writer, "commit"), resume = app.resumeDropwise(request, input);
      await vi.waitFor(() => expect(commit).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ operation: DropwiseLifecycleOperation.DisposeResidue }) }), expect.any(Function)));
      const entry = (token: string, credential_version = 1) => ({ token: token.repeat(43), credential_version, status: CredentialStatus.Active, updated_at: new Date().toISOString() });
      env.authority.replace({ schema_version: 1, entries: { management: entry("d", 2), mcp: entry("b"), vision: entry("c") } });
      env.files.beforeSync = null; blocked.release(); await preceding;
      const result = await resume;
      expect(result).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Failed, error: { code: ApiErrorCode.AuthInvalid } } });
      expect(await app.resumeDropwise(request, input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.AuthInvalid } });
      expect(await app.resumeDropwise({ ...request, principal: { ...request.principal, credential_version: 2 } }, input))
        .toMatchObject({ status: AdmissionStatus.Duplicate, record: { status: RequestStatus.Failed, error: { code: ApiErrorCode.AuthInvalid } } });
      expect(lifecycle(env, id, DropwiseLifecycleOperation.DisposeResidue)).toHaveLength(0);
      expect(env.writer.readTask(id)).toEqual(task);
      expect(env.writer.readDevice(device.entity_id)).toEqual(device);
    } finally { env.files.beforeSync = null; blocked.release(); shutdown.abort(); await preceding; await app.drain(); await env.close(); }
  });

  it("等待支持查询、去重和跨用途名额，提前醒来只等原期限余下1ms并复用实例", async () => {
    const env = await setup(), first = gate(), releaseFirst = gate(), second = gate(), releaseSecond = gate();
    let app: ServiceApplication | null = null, count = 0;
    const sleep = vi.fn(async (ms: number) => {
      count++;
      if (count === 1) { first.release(); await releaseFirst.promise; env.setNow(env.current() + ms - 1); return; }
      if (count === 2) { second.release(); await releaseSecond.promise; }
      await env.options.clock.sleep(ms);
    });
    try {
      app = new ServiceApplication({ ...env.options, clock: { ...env.options.clock, sleep } });
      const request = env.request(ClientPurpose.Mcp), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted);
      const draining = app.drain().then(() => { throw new Error("Expected original deadline sleep."); });
      await Promise.race([first.promise, draining]); await env.pauseHeartbeat();
      const task = env.writer.readTask(id)!, progress = task.value.progress;
      if (progress?.action !== ActionType.Dropwise) throw new Error("Dropwise required.");
      const deadline = progress.deadline_at, bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), actor = env.factory.mock.results[0]!.value;
      expect(actor).toBeInstanceOf(DropwiseDriver);
      const execute = vi.spyOn(actor, "execute");
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        progress: { stage: DropwiseStage.Dispense, portion_index: 1, delivered_steps: "2", deadline_at: deadline }, execution_blocked: null } });
      expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(), input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.ExperimentBusy } });
      await fixedResult(app, request, accepted); releaseFirst.release(); await Promise.race([second.promise, draining]);
      expect(sleep.mock.calls.slice(0, 2)).toEqual([[env.input.task.value.snapshot.actions.dropwise_interval_ms], [1]]);
      expect(actor.status()).toMatchObject({ deadline_at: deadline, stage: DropwiseStage.Dispense });
      expect(execute).toHaveBeenCalledTimes(1); expect(execute.mock.calls[0]![0]).toMatchObject({ task_id: id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, node_id: progress.node_id, action_index: 0 } });
      expect(env.writer.readTask(id)).toEqual(task); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled();
      expect(env.factory).toHaveBeenCalledTimes(1); submit.mockRestore(); env.resumeHeartbeat(); releaseSecond.release(); await app.drain();
      expect(env.writer.readTask(id)?.value.status).toBe(TaskStatus.Succeeded); expect(env.factory).toHaveBeenCalledTimes(1);
    } finally { releaseFirst.release(); releaseSecond.release(); env.resumeHeartbeat(); try { await app?.drain(); } finally { await env.close(); } }
  });

  it("受理同步前零工厂调用、零submit且尚未发布任务", async () => {
    const env = await setup(), entered = gate(), released = gate(); let pending: ReturnType<ServiceApplication["submit"]> | undefined;
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (records(env).at(-1)?.event_type === JournalEventType.TaskAccepted) { entered.release(); await released.promise; } };
      pending = env.app.submit(ServiceOperation.TaskSubmit, env.request(), input);
      await Promise.race([entered.promise, pending.then(value => { throw new Error(JSON.stringify(value)); })]);
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.writer.unfinishedTaskIds()).toEqual([]);
      env.files.beforeSync = null; env.resumeHeartbeat(); released.release(); taskId(await pending); await env.app.drain();
    } finally { env.files.beforeSync = null; env.resumeHeartbeat(); released.release(); try { await pending; } finally { await env.close(); } }
  });

  it("缺少动作工厂、其他来源余液及Unknown均在登记前拒绝且零副作用", async () => {
    const env = await setup({ nonempty: true });
    try {
      await env.pauseHeartbeat(); const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      const { dropwise_factory: _factory, ...missing } = env.options;
      const unknown = createActionContext().device.value.liquid_path.syringe_contents;
      if (unknown.knowledge !== StateCertainty.Unknown) throw new Error("Unknown required.");
      const unknownApp = new ServiceApplication({ ...env.options, context(task) { const current = env.options.context(task);
        return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...current.device.value.liquid_path,
          knowledge: StateCertainty.Unknown, syringe_contents: unknown } } } }; } });
      for (const [app, code] of [[new ServiceApplication(missing), ApiErrorCode.UnsupportedAction],
        [env.app, ApiErrorCode.PreconditionFailed], [unknownApp, ApiErrorCode.PreconditionFailed]] as const) {
        const request = env.request();
        expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Rejected, request_registered: false, error: { code } });
        expect(await app.query(ServiceOperation.RequestGet, request.principal, { purpose: request.principal.purpose, request_id: request.request_id })).toMatchObject({ error: { code: ApiErrorCode.NotFound } });
      }
      expect(env.factory).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes.equals(bytes)).toBe(true);
      expect(env.writer.unfinishedTaskIds()).toEqual([]);
    } finally { await env.close(); }
  });

  it("预检假空但运行store真实异源非空时保存Paused和原结果并保名额", async () => {
    const env = await setup({ nonempty: true }); let app: ServiceApplication | null = null;
    try {
      await env.pauseHeartbeat(); const submit = vi.spyOn(env.port, "submit"), device = env.writer.readDevice(env.input.device.entity_id);
      app = new ServiceApplication({ ...env.options, context(task) { const current = env.options.context(task), path = current.device.value.liquid_path;
        if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
        return { ...current, device: { ...current.device, value: { ...current.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
          value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } } }; } });
      const request = env.request(), accepted = await app.submit(ServiceOperation.TaskSubmit, request, input), id = taskId(accepted); await app.drain();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Paused,
        progress: { stage: DropwiseStage.Inspect }, pause: { reason: PauseReason.PreconditionFailed, locked: false }, execution_blocked: ServiceDropwiseTaskCode.TaskPaused } });
      expect(env.writer.readDevice(env.input.device.entity_id)).toEqual(device); expect(submit).not.toHaveBeenCalled();
      expect(await app.submit(ServiceOperation.TaskSubmit, request, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ error: { code: ApiErrorCode.ExperimentBusy } });
      expect(env.factory).toHaveBeenCalledTimes(1); await fixedResult(app, request, accepted); replay(env, id);
    } finally { try { await app?.drain(); } finally { await env.close(); } }
  });

  it.each([DropwiseLifecycleOperation.Inspect, DropwiseLifecycleOperation.Complete])("%s刷盘失败保留原阶段、故障、受理结果和名额，重复不重启", async operation => {
    const env = await setup(); let app: ServiceApplication | null = null, recovered = false;
    try {
      app = new ServiceApplication({ ...env.options, storage: () => recovered ? { writable: true, storage_epoch: env.writer.status().storage_epoch } : env.options.storage() });
      env.files.beforeSync = async () => { const last = records(env).at(-1);
        if (last?.event_type === JournalEventType.DropwiseLifecycleCommitted && last.payload.operation === operation) env.files.syncFault = fault; };
      const request = env.request(), submitted = plan(operation === DropwiseLifecycleOperation.Complete ? 2 : 0), accepted = await app.submit(ServiceOperation.TaskSubmit, request, submitted), id = taskId(accepted);
      await app.drain(); await env.pauseHeartbeat();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: {
        status: operation === DropwiseLifecycleOperation.Inspect ? TaskStatus.Accepted : TaskStatus.Running, execution_blocked: DropwiseExecutionCode.LifecycleNotDurable } });
      const task = env.writer.readTask(id)!;
      if (operation === DropwiseLifecycleOperation.Inspect) expect(task.value).toMatchObject({ progress: null, started_at: null });
      else expect(task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } });
      expect(env.writer.unfinishedTaskIds()).toEqual([id]); const bytes = Buffer.from(env.files.bytes);
      expect(await app.submit(ServiceOperation.TaskSubmit, request, submitted)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(env.factory).toHaveBeenCalledTimes(1); await fixedResult(app, request, accepted);
      recovered = true;
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ error: { code: ApiErrorCode.ExperimentBusy } });
      expect(env.files.bytes.equals(bytes)).toBe(true);
    } finally { try { await app?.drain(); } finally { await env.close(); } }
  });

  it.each([NativeOperation.PumpMove, NativeOperation.Parallel])("UNKNOWN %s保预留、Unknown、原错误和名额，不继续Complete且重放一致", async operation => {
    const env = await setup(); let app: ServiceApplication | null = null;
    const factory = vi.fn((candidate: Parameters<NonNullable<typeof env.options.dropwise_factory>>[0]) => new DropwiseDriver({ ...env.deviceOptions, store: candidate.store,
      recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) { const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === operation && observation.result.result_code === TerminalCode.Ok)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result,
            result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } }));
    try {
      app = new ServiceApplication({ ...env.options, dropwise_factory: factory });
      const request = env.request(), submitted = plan(operation === NativeOperation.Parallel ? 2 : 0), accepted = await app.submit(ServiceOperation.TaskSubmit, request, submitted), id = taskId(accepted);
      await app.drain(); await env.pauseHeartbeat();
      expect(await app.query(ServiceOperation.TaskGet, request.principal, { task_id: id })).toMatchObject({ data: { status: TaskStatus.Running,
        execution_blocked: PumpContextErrorCode.InvalidFact, inflight_unit: { operation_id: expect.any(String) } } });
      const task = env.writer.readTask(id)!, device = env.writer.readDevice(env.input.device.entity_id)!;
      if (operation === NativeOperation.PumpMove) {
        expect(task.value).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "0" }], progress: { stage: DropwiseStage.Aspirate, delivered_steps: "0",
          pending_unit_id: expect.any(String), transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0" } } });
        expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "10000000", denominator: "1" }, reserved: { numerator: "575", denominator: "1" } });
        expect(device.value.resources.SYRINGE.position.knowledge).toBe(StateCertainty.Unknown);
        expect(lifecycle(env, id, DropwiseLifecycleOperation.PrepareTarget)).toHaveLength(0);
      } else {
        expect(task.value).toMatchObject({ budgets: [{ used_steps: "23", reserved_steps: "0" }], progress: { stage: DropwiseStage.PostClean, delivered_steps: "23",
          clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, pending_unit_id: expect.any(String) } } });
        expect(device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
        expect(env.writer.readInventory(fixtureId(43))?.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "1750000", denominator: "1" } });
        expect(lifecycle(env, id, DropwiseLifecycleOperation.ContinuePostClean)).toHaveLength(0);
      }
      const log = taskRecords(env, id), commands = log.filter(record => record.event_type === JournalEventType.SendIntent);
      expect(commands.at(-1).payload.command.operation).toBe(operation);
      expect(commands.filter(record => record.payload.command.operation === operation)).toHaveLength(1);
      expect(lifecycle(env, id, DropwiseLifecycleOperation.Complete)).toHaveLength(0);
      expect(log.some(record => record.event_type === JournalEventType.DeviceObservation && record.payload.observation.kind === ObservationKind.Terminal
        && record.payload.observation.result.operation === operation && record.payload.observation.result.result_code === TerminalCode.Unknown)).toBe(true);
      const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(await app.submit(ServiceOperation.TaskSubmit, request, submitted)).toMatchObject({ status: AdmissionStatus.Duplicate });
      expect(await app.submit(ServiceOperation.TaskSubmit, env.request(ClientPurpose.Mcp), input)).toMatchObject({ error: { code: ApiErrorCode.ExperimentBusy } });
      expect(factory).toHaveBeenCalledTimes(1); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes.equals(bytes)).toBe(true);
      await fixedResult(app, request, accepted); replay(env, id);
    } finally { try { await app?.drain(); } finally { await env.close(); } }
  });
});
