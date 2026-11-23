import { journalRecords } from "../fixtures/journal-records.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { Effect, EvidenceBasis, MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { EffectDestinationKind, JournalEventType, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { StartupArmExecutionCode as Code, StartupArmExecutionStatus as Status } from "../../src/application/tasks/actions/startup-arm-execution.js";
import { StartupArmExecutor } from "../../src/application/tasks/actions/startup-arm-executor.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { createStartupArmExecutorStore, startupArmGate, startupArmRequest } from "../fixtures/startup-arm-executor.js";
import type { StartupArmExecutorStore } from "../fixtures/startup-arm-executor.js";
import { createStartupInspectionCommitInput, startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { createWaterPositionContext } from "../fixtures/water-position.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

function records(env: Pick<StartupArmExecutorStore, "files">) {
  return journalRecords(env.files.bytes);
}
function replay(env: Pick<StartupArmExecutorStore, "writer" | "files"> & Readonly<{ segment: string }>, task_id: string, device_id: string, inventories: readonly string[]) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(task_id)).toEqual(env.writer.readTask(task_id));
  expect(source.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
  for (const id of inventories) expect(source.readInventory(id)).toEqual(env.writer.readInventory(id));
}
function expectReservation(env: StartupArmExecutorStore) {
  const reserve = records(env).find(record => record.event_type === JournalEventType.StartupLifecycleCommitted
    && record.payload.operation === StartupLifecycleOperation.ReserveArm);
  expect(reserve).toBeDefined();
  expect(env.current().task).toEqual(reserve.payload.changes[0].replacement);
  expect(env.current().device).toEqual(reserve.payload.changes[1].replacement);
  expect(env.current().task.value.inflight_unit).toMatchObject({ unit_id: env.request.execution_identity.unit_id });
  expect(env.current().device.value.armed).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: false } });
}
const syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
  message: "Injected startup ARM failure.", write_outcome: WriteOutcome.Uncertain };

describe("启动ARM端口执行器", () => {
  it("准确绑定ARM、SYSTEM和None成员，按原预留保存事实并回Inspect，显式检查后交接且整链可重放", async () => {
    const env = await createStartupArmExecutorStore(), before = env.current(), actor = new StartupArmExecutor(env.options);
    const req = { ...env.request, correlation: { task_id: randomUUID(), action_id: randomUUID(), unit_id: randomUUID(), operation_id: randomUUID(),
      communication_generation: randomUUID(), pico_request_id: 99, member_index: 4 } }, original = structuredClone(req);
    try {
      const result = await actor.execute(req);
      expect(result).toMatchObject({ status: Status.Succeeded, receipt: { storage_epoch: 1 } });
      expect(req).toEqual(original); expect(actor.status()).toEqual({ active: false, blocked: false, code: null });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
      expect(env.submitted[0]).toMatchObject({ unit_id: req.execution_identity.unit_id, operation_id: req.execution_identity.operation_id,
        command: { operation: NativeOperation.Arm, params: { state_version: before.device.value.protocol_state_version, profile_version: before.task.value.snapshot.profile_version } },
        resources: [DeviceResource.System], reservation_commit_ids: [req.reserve_commit_id], target_operation_id: null,
        snapshot_refs: env.options.snapshot_refs, member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.None,
          requested_steps: "0", destination: { kind: EffectDestinationKind.None }, liquid_path_effect: LiquidPathEffect.Preserve }],
        correlation: { task_id: req.task_id, action_id: req.identity.action_id, ...req.execution_identity,
          communication_generation: before.device.value.communication_generation } });
      expect(env.submitted[0]?.correlation.member_index).toBeUndefined(); expect(env.submitted[0]?.correlation.pico_request_id).toBeUndefined();
      const chain = records(env).slice(2);
      expect(chain.map(record => record.event_type)).toEqual([JournalEventType.StartupLifecycleCommitted, JournalEventType.SendIntent,
        JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation, JournalEventType.StartupLifecycleCommitted]);
      expect(chain[0].payload).toMatchObject({ commit_id: req.reserve_commit_id, operation: StartupLifecycleOperation.ReserveArm,
        parent_node_id: req.identity.node_id, arm_node_id: req.arm_node_id, action_result: null });
      expect(chain[0].payload.changes[0].replacement.value.inflight_unit).toMatchObject({ node_id: req.arm_node_id, next_progress: { node_id: req.identity.node_id, stage: StartupStage.Inspect } });
      expect(chain[1].payload.reservation_commit_ids).toEqual([req.reserve_commit_id]);
      expect(chain[4].payload).toMatchObject({ commit_id: req.settle_commit_id, operation: StartupLifecycleOperation.SettleArm,
        input_event_ids: [chain[3].event_id], action_result: null });
      if (result.status !== Status.Succeeded) throw new Error("Startup ARM success required.");
      expect(result.receipt.event_id).toBe(chain[4].event_id);
      const after = env.current();
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 0, inflight_unit: null,
        progress: { node_id: req.identity.node_id, stage: StartupStage.Inspect, completed: false, pending_unit_id: null }, budgets: before.task.value.budgets });
      expect(after.device.value).toMatchObject({ mode: MotionMode.Idle, armed: { knowledge: StateCertainty.Known, value: true } });
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(after.inventories).toEqual(before.inventories);
      replay(env, req.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
      const inspection = prepareStartupInspectionCommit({ ...after, now_ms: env.options.now() }, { ...startupInspectionIdentity(), parent_node_id: req.identity.node_id });
      expect((await env.writer.commit(inspection)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, inflight_unit: null, pause: null });
      replay(env, req.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("两次业务sync前均不发布，预留前不派发，忙碌拒绝且请求与快照引用隔离", async () => {
    const env = await createStartupArmExecutorStore(), before = env.current(), original = structuredClone(env.request), snapshots = structuredClone(env.options.snapshot_refs);
    const actor = new StartupArmExecutor(env.options), reserveEntered = startupArmGate(), reserveRelease = startupArmGate(), settleEntered = startupArmGate(), settleRelease = startupArmGate();
    env.files.beforeSync = async () => {
      const last = records(env).at(-1);
      if (last.event_type !== JournalEventType.StartupLifecycleCommitted) return;
      if (last.payload.operation === StartupLifecycleOperation.ReserveArm) { reserveEntered.release(); await reserveRelease.promise; }
      if (last.payload.operation === StartupLifecycleOperation.SettleArm) { settleEntered.release(); await settleRelease.promise; }
    };
    const pending = actor.execute(env.request);
    try {
      await Promise.race([reserveEntered.promise, pending.then(result => { throw new Error(`Reserve sync unavailable: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before); expect(env.submitted).toHaveLength(0); expect(actor.status().active).toBe(true);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(env.request, "reserve_commit_id", randomUUID()); Reflect.set(env.request, "settle_commit_id", randomUUID());
      Reflect.set(env.request.identity, "action_id", randomUUID()); Reflect.set(env.request.identity, "node_id", randomUUID());
      Reflect.set(env.request, "arm_node_id", randomUUID()); Reflect.set(env.request.execution_identity, "operation_id", randomUUID());
      Reflect.set(env.request.correlation, "task_id", randomUUID()); Reflect.set(env.options.snapshot_refs, "config_hash", "0".repeat(64));
      reserveRelease.release();
      await Promise.race([settleEntered.promise, pending.then(result => { throw new Error(`Settle sync unavailable: ${JSON.stringify(result)}`); })]);
      const reserve = records(env).find(record => record.payload.operation === StartupLifecycleOperation.ReserveArm);
      expect(env.current().task).toEqual(reserve.payload.changes[0].replacement); expect(env.current().device).toEqual(reserve.payload.changes[1].replacement);
      expect(env.current().device.value.armed.knowledge).toBe(StateCertainty.Unknown);
      expect(env.submitted).toHaveLength(1); expect(env.submitted[0]).toMatchObject({ operation_id: original.execution_identity.operation_id,
        reservation_commit_ids: [original.reserve_commit_id], snapshot_refs: snapshots });
      settleRelease.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(records(env).at(-1).payload.commit_id).toBe(original.settle_commit_id);
      expect(actor.status().active).toBe(false); expect(env.listeners.size).toBe(0);
    } finally { reserveRelease.release(); settleRelease.release(); await pending; await env.port.close(); await env.dispose(); }
  });

  it("旧task、版本、首动作身份和下标及相同或坏commitID在派发前拒绝", async () => {
    const env = await createStartupArmExecutorStore(), actor = new StartupArmExecutor(env.options), before = env.current(), bytes = Buffer.from(env.files.bytes);
    const req = env.request;
    try {
      for (const invalid of [{ ...req, task_id: randomUUID() }, { ...req, expected_task_version: req.expected_task_version + 1 },
        { ...req, identity: { ...req.identity, action_id: randomUUID() } }, { ...req, identity: { ...req.identity, action_index: 1 } },
        { ...req, identity: { ...req.identity, node_id: "invalid" } }, { ...req, arm_node_id: "invalid" },
        { ...req, settle_commit_id: req.reserve_commit_id }, { ...req, reserve_commit_id: "invalid" }, { ...req, settle_commit_id: "invalid" }]) {
        expect((await actor.execute(invalid)).status).toBe(Status.Rejected);
      }
      expect(env.submitted).toHaveLength(0); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      expect(actor.status()).toEqual({ active: false, blocked: false, code: null });
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("预留sync失败保留旧双实体并阻塞，后续调用不派发", async () => {
    const env = await createStartupArmExecutorStore(), before = env.current(), actor = new StartupArmExecutor(env.options);
    try {
      env.files.syncFault = syncFault;
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(env.current()).toEqual(before); expect(env.submitted).toHaveLength(0);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
      expect(actor.status()).toEqual({ active: false, blocked: true, code: Code.ReserveNotDurable });
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("登记sync失败仍把同操作原终态保存在故障缓冲，保留未知许可及在途单元", async () => {
    const env = await createStartupArmExecutorStore(), actor = new StartupArmExecutor({ ...env.options, recorder: {
      recordRegistered(...args) { env.files.syncFault = syncFault; return env.policy.recordRegistered(...args); },
      recordObservation: env.policy.recordObservation.bind(env.policy),
    } });
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
      expectReservation(env); expect(env.policy.status().unpersisted_records).toBeGreaterThanOrEqual(2);
      const raw = env.policy.unpersistedEvidence().find(value => "event_type" in value && value.event_type === JournalEventType.DeviceObservation);
      expect(raw).toMatchObject({ event_type: JournalEventType.DeviceObservation, payload: { operation_id: env.request.execution_identity.operation_id,
        observation: env.observed[0]?.observation } });
      expect(env.listeners.size).toBe(0); expect(actor.status().active).toBe(false);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("原终态sync失败缓冲完整raw，不结算且阻塞实例不重发", async () => {
    const env = await createStartupArmExecutorStore(), actor = new StartupArmExecutor({ ...env.options, recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy),
      recordObservation(...args) { env.files.syncFault = syncFault; return env.policy.recordObservation(...args); },
    } });
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ObservationNotDurable }); expectReservation(env);
      expect(env.policy.unpersistedEvidence()).toMatchObject([{ event_type: JournalEventType.DeviceObservation,
        payload: { observation: env.observed[0]?.observation, operation_id: env.request.execution_identity.operation_id } }]);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("结算sync失败保留已发布预留与原终态事实", async () => {
    const env = await createStartupArmExecutorStore(), actor = new StartupArmExecutor(env.options);
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1).payload.operation === StartupLifecycleOperation.SettleArm) env.files.syncFault = syncFault; };
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReservation(env);
      expect(records(env).filter(record => record.event_type === JournalEventType.DeviceObservation)).toHaveLength(1);
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0); expect(actor.status().active).toBe(false);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each([false, true])("预留sync期间通信代次变化=%s，刷盘后仍保留预留且不派发", async generation => {
    const env = await createStartupArmExecutorStore(); let epoch = 1;
    const actor = new StartupArmExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
    try {
      env.files.beforeSync = async () => { if (generation) env.changeGeneration(); else epoch = 2; };
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: generation ? Code.ReservationInvalidated : Code.StorageEpochChanged });
      expectReservation(env); expect(env.submitted).toHaveLength(0); expect(env.listeners.size).toBe(0);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each([false, true])("保存原终态后通信代次变化=%s，保留未知许可和原事实且不结算", async generation => {
    const env = await createStartupArmExecutorStore(); let epoch = 1;
    const actor = new StartupArmExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }), recorder: {
      recordRegistered: env.policy.recordRegistered.bind(env.policy),
      async recordObservation(...args) { const saved = await env.policy.recordObservation(...args); if (generation) env.changeGeneration(); else epoch = 2; return saved; },
    } });
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: generation ? Code.CommunicationGenerationChanged : Code.ObservationNotDurable });
      expectReservation(env); expect(records(env).filter(record => record.event_type === JournalEventType.DeviceObservation)).toHaveLength(1);
      expect(records(env).filter(record => record.payload.operation === StartupLifecycleOperation.SettleArm)).toHaveLength(0);
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each([TerminalCode.Unknown, TerminalCode.Rejected])("%s保存原raw，保留未知许可与在途单元，不结算不重发", async code => {
    const env = await createStartupArmExecutorStore(code), actor = new StartupArmExecutor(env.options);
    try {
      expect((await actor.execute(env.request)).status).toBe(Status.Blocked); expectReservation(env);
      const terminal = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation);
      expect(terminal).toHaveLength(1); expect(terminal[0].payload.observation).toEqual(env.observed[0]?.observation);
      expect(terminal[0].payload.observation.result.result_code).toBe(code);
      expect(records(env).filter(record => record.payload.operation === StartupLifecycleOperation.SettleArm)).toHaveLength(0);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("同内容AlreadyCommitted回执可继续，成功后原请求重入不重复派发", async () => {
    const env = await createStartupArmExecutorStore();
    const actor = new StartupArmExecutor({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
        const duplicate = await env.writer.commit(draft); expect(duplicate.status).toBe(WriteStatus.AlreadyCommitted); return duplicate;
      },
    } });
    try {
      expect((await actor.execute(env.request)).status).toBe(Status.Succeeded);
      const bytes = Buffer.from(env.files.bytes);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new StartupArmExecutor(env.options).execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.submitted).toHaveLength(1); expect(env.files.bytes).toEqual(bytes); expect(env.listeners.size).toBe(0);
      expect(actor.status()).toEqual({ active: false, blocked: false, code: null });
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each([false, true])("保存原终态后异常=%s，异常路径解除监听并阻塞后续派发", async afterObservation => {
    const env = await createStartupArmExecutorStore(); let attempts = 0;
    const actor = new StartupArmExecutor({ ...env.options,
      device: { ...env.port, submit(descriptor) { attempts += 1; if (!afterObservation) throw new Error("Injected submit failure."); return env.port.submit(descriptor); } },
      recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        async recordObservation(...args) { await env.policy.recordObservation(...args); throw new Error("Injected observation failure."); } },
    });
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutionFailed }); expectReservation(env);
      expect(env.listeners.size).toBe(0); expect(actor.status()).toEqual({ active: false, blocked: true, code: Code.ExecutionFailed });
      expect(records(env).filter(record => record.event_type === JournalEventType.DeviceObservation)).toHaveLength(afterObservation ? 1 : 0);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(attempts).toBe(1);
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("真实独立Worker经DISARM和SYSTEM建立Unarmed，执行器ARM后仅两生命周期记录，无额外STATE或设备旁路，显式检查完成并整链重放", async () => {
    const base = createWaterPositionContext(), startup = createStartupInspectionCommitInput([]);
    expect(startup.task.value.snapshot).toEqual(base.task.value.snapshot);
    const env = await waterPositionRuntime(true, { accepted_only: true }, { ...base, task: startup.task });
    try {
      const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer,
        device_id: env.input.device.entity_id, snapshot_refs: env.options.snapshot_refs });
      const initial = env.current();
      expect(initial.task.value.status).toBe(TaskStatus.Accepted);
      if (initial.device.value.protocol_state_version === null) throw new Error("Initial protocol state required.");
      expect((await commands.execute({ operation: NativeOperation.Disarm, params: { state_version: initial.device.value.protocol_state_version } })).operation).toBe(NativeOperation.Disarm);
      expect(env.current().device).toEqual(initial.device);
      const system = await commands.execute({ operation: NativeOperation.State, params: { resource: DeviceResource.System } }, true);
      if (system.operation !== NativeOperation.State || system.result_code === TerminalCode.Rejected || !("state_version" in system.payload)) throw new Error("SYSTEM baseline required.");
      const before = env.current(), inventories = env.input.inventories.map(item => env.writer.readInventory(item.entity_id));
      expect(before.device.value).toMatchObject({ mode: MotionMode.Unarmed, protocol_state_version: system.payload.state_version,
        armed: { knowledge: StateCertainty.Known, value: false } });
      const offset = records(env).length, req = startupArmRequest(before.task), actor = new StartupArmExecutor({ ...env.options });
      const result = await actor.execute(req);
      expect(result).toMatchObject({ status: Status.Succeeded, receipt: { storage_epoch: 1 } });
      const chain = records(env).slice(offset), intents = chain.filter(record => record.event_type === JournalEventType.SendIntent);
      expect(chain.map(record => record.event_type)).toEqual([JournalEventType.StartupLifecycleCommitted, JournalEventType.SendIntent,
        JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation, JournalEventType.StartupLifecycleCommitted]);
      expect(intents).toHaveLength(1);
      expect(intents[0].payload).toMatchObject({ command: { operation: NativeOperation.Arm, params: {
        state_version: before.device.value.protocol_state_version, profile_version: before.task.value.snapshot.profile_version } }, reservation_commit_ids: [req.reserve_commit_id], resources: [DeviceResource.System] });
      expect(chain.filter(record => record.event_type === JournalEventType.DeviceStateCommitted)).toHaveLength(0);
      expect(chain.filter(record => record.event_type === JournalEventType.StartupLifecycleCommitted).map(record => record.payload.operation))
        .toEqual([StartupLifecycleOperation.ReserveArm, StartupLifecycleOperation.SettleArm]);
      const terminal = chain.find(record => record.event_type === JournalEventType.DeviceObservation);
      expect(terminal.payload.observation).toMatchObject({ kind: ObservationKind.Terminal, result: { operation: NativeOperation.Arm,
        result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Software, payload: { mode: MotionMode.Idle } } });
      const after = env.current();
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 0, inflight_unit: null,
        progress: { stage: StartupStage.Inspect, completed: false, node_id: req.identity.node_id }, budgets: before.task.value.budgets });
      expect(after.device.value).toMatchObject({ mode: MotionMode.Idle, protocol_state_version: terminal.payload.observation.result.payload.state_version,
        armed: { knowledge: StateCertainty.Known, value: true, evidence_ids: [terminal.event_id] } });
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(env.input.inventories.map(item => env.writer.readInventory(item.entity_id))).toEqual(inventories);
      const inspect = prepareStartupInspectionCommit(after, { ...startupInspectionIdentity(), parent_node_id: req.identity.node_id });
      expect((await env.writer.commit(inspect)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Succeeded, inflight_unit: null, pause: null,
        progress: { stage: StartupStage.Done, completed: true } });
      replay(env, req.task_id, before.device.entity_id, env.input.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.files.close(); }
  }, 30000);
});
