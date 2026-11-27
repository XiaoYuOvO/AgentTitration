import { journalRecords } from "../fixtures/journal-records.js";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { CommunicationState, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { Board, DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StartupLifecycleOperation } from "../../../contracts/src/startup-lifecycle-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { StartupDriverCode as Code, StartupDriverStatus as Status } from "../../src/application/tasks/actions/startup-driver-execution.js";
import { StartupDriver } from "../../src/application/tasks/actions/startup-driver.js";
import { prepareStartupInspectionCommit } from "../../src/application/tasks/actions/startup-inspection-commit.js";
import type { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import type { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { startupArmGate } from "../fixtures/startup-arm-executor.js";
import { createStartupDriverArmStore, createStartupDriverInspectionStore, startupDriverRequest } from "../fixtures/startup-driver.js";
import { createStartupInspectionCommitInput, startupInspectionIdentity } from "../fixtures/startup-inspection-commit.js";
import { startupKnown } from "../fixtures/startup-inspection.js";
import { createWaterPositionContext } from "../fixtures/water-position.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

function records(env: Readonly<{ files: MemoryJournalFiles }>) {
  return journalRecords(env.files.bytes);
}
function replay(env: Readonly<{ files: MemoryJournalFiles; writer: AuthoritativeJournalStore; segment: string }>, task_id: string,
  device_id: string, inventories: readonly string[], bytes = env.files.bytes) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(task_id)).toEqual(env.writer.readTask(task_id));
  expect(source.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
  for (const id of inventories) expect(source.readInventory(id)).toEqual(env.writer.readInventory(id));
}
const syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
  message: "Injected startup Inspect failure.", write_outcome: WriteOutcome.Uncertain };

describe("启动ARM与Inspect父驱动", () => {
  it("已准备设备仅Inspect，单Start完成、Start+Uv只交接，旧请求重入不新增记录", async () => {
    for (const following of [[], [{ action: ActionType.Uv, volume_ml: 0.00875 }]] as const) {
      const env = await createStartupDriverInspectionStore(createStartupInspectionCommitInput(following));
      const before = env.current(), actor = new StartupDriver(env.options), request = structuredClone(env.request), offset = records(env).length;
      try {
        const result = await actor.execute(env.request);
        expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task, receipt: { storage_epoch: 1 } });
        expect(env.request).toEqual(request); expect(env.submitted).toHaveLength(0);
        const chain = records(env).slice(offset);
        expect(chain).toHaveLength(1);
        expect(chain[0]).toMatchObject({ event_type: JournalEventType.StartupLifecycleCommitted,
          payload: { operation: StartupLifecycleOperation.Inspect, parent_node_id: request.identity.node_id } });
        expect(env.current().task.value).toMatchObject(following.length === 0
          ? { status: TaskStatus.Succeeded, action_index: 0, progress: { stage: StartupStage.Done, completed: true } }
          : { status: TaskStatus.Running, action_index: 1, progress: null, inflight_unit: null, pause: null });
        expect(env.current().device).toEqual(before.device); expect(env.current().inventories).toEqual(before.inventories);
        expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
        expect(actor.status()).toEqual({ active: false, blocked: false, code: null, stage: StartupStage.Done });
        const bytes = Buffer.from(env.files.bytes);
        expect(await actor.execute(request)).toEqual({ status: Status.Rejected, code: Code.InvalidState });
        expect(await new StartupDriver(env.options).execute(request)).toEqual({ status: Status.Rejected, code: Code.InvalidState });
        expect(env.files.bytes).toEqual(bytes); expect(env.submitted).toHaveLength(0);
        replay(env, request.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
      } finally { await env.port.close(); await env.dispose(); }
    }
  });

  it("Unarmed复用真实policy完成ARM五记录与Inspect一记录，保留预算、库存、液路和参考并整链重放", async () => {
    const env = await createStartupDriverArmStore(), before = env.current(), actor = new StartupDriver(env.options), offset = records(env).length;
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Succeeded, task: env.current().task, receipt: { storage_epoch: 1 } });
      const chain = records(env).slice(offset);
      expect(chain.map(record => record.event_type)).toEqual([JournalEventType.StartupLifecycleCommitted, JournalEventType.SendIntent,
        JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation, JournalEventType.StartupLifecycleCommitted, JournalEventType.StartupLifecycleCommitted]);
      expect(chain.filter(record => record.event_type === JournalEventType.StartupLifecycleCommitted).map(record => record.payload.operation))
        .toEqual([StartupLifecycleOperation.ReserveArm, StartupLifecycleOperation.SettleArm, StartupLifecycleOperation.Inspect]);
      expect(env.submitted).toHaveLength(1);
      expect(env.submitted[0]).toMatchObject({ command: { operation: NativeOperation.Arm,
        params: { state_version: before.device.value.protocol_state_version, profile_version: before.task.value.snapshot.profile_version } },
        resources: [DeviceResource.System], reservation_commit_ids: [chain[0].payload.commit_id], snapshot_refs: env.options.snapshot_refs });
      expect(chain[0].payload.parent_node_id).toBe(env.request.identity.node_id);
      expect(chain[4].payload.changes[0].replacement).toMatchObject({ version: before.task.version + 2,
        value: { task_version: before.task.value.task_version + 2, progress: { stage: StartupStage.Inspect, node_id: env.request.identity.node_id } } });
      expect(chain[4].payload.changes[1].replacement.version).toBe(before.device.version + 2);
      const after = env.current();
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, inflight_unit: null, pause: null });
      expect(after.task.version).toBe(before.task.version + 3); expect(after.task.value.task_version).toBe(before.task.value.task_version + 3);
      expect(after.device.value).toMatchObject({ mode: MotionMode.Idle, armed: { knowledge: StateCertainty.Known, value: true } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(env.listeners.size).toBe(0);
      const bytes = Buffer.from(env.files.bytes);
      expect(await actor.execute(env.request)).toEqual({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.submitted).toHaveLength(1); expect(env.files.bytes).toEqual(bytes);
      replay(env, env.request.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each(["capability", "unsynced", "unresolved", "hold", "fault"] as const)("初始化前注入%s，普通或锁定暂停仅保存原Inspect及原权限", async condition => {
    const base = createStartupInspectionCommitInput(), locked = ["unresolved", "hold", "fault"].includes(condition);
    const input = { ...base, device: { ...base.device, value: { ...base.device.value,
      ...(condition === "capability" ? { capabilities: { ...base.device.value.capabilities, UV: startupKnown(false) } } : {}),
      ...(condition === "unsynced" ? { comm_state: CommunicationState.Unsynced, communication_generation: null, protocol_state_version: null } : {}),
      ...(condition === "hold" ? { mode: MotionMode.Hold } : {}), ...(condition === "fault" ? { mode: MotionMode.Fault } : {}),
      ...(condition === "unresolved" ? { mode: MotionMode.Unarmed, armed: startupKnown(false), unresolved_effects: [randomUUID()] } : {}),
    } } };
    const env = await createStartupDriverInspectionStore(input), before = env.current(), actor = new StartupDriver(env.options), offset = records(env).length;
    try {
      const result = await actor.execute(env.request), after = env.current();
      expect(result).toMatchObject({ status: Status.Paused, task: after.task, receipt: { storage_epoch: 1 } });
      expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, action_index: 0, inflight_unit: null,
        progress: { stage: StartupStage.Inspect, completed: false, node_id: env.request.identity.node_id, pending_unit_id: null },
        pause: { locked, reason: locked ? PauseReason.DeviceUnknown : PauseReason.DeviceNotReady,
          allowed_operations: locked ? [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] : [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } });
      expect(records(env).slice(offset).map(record => record.payload.operation)).toEqual([StartupLifecycleOperation.Inspect]);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(env.submitted).toHaveLength(0);
      expect(actor.status()).toMatchObject({ active: false, blocked: false, code: null, stage: StartupStage.Inspect });
      replay(env, env.request.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("task、版本、首动作、actionIndex及非法父node聚合拒绝，派发前无写入", async () => {
    const env = await createStartupDriverArmStore(), actor = new StartupDriver(env.options), before = env.current(), bytes = Buffer.from(env.files.bytes), req = env.request;
    try {
      for (const invalid of [{ ...req, task_id: randomUUID() }, { ...req, expected_task_version: req.expected_task_version + 1 },
        { ...req, identity: { ...req.identity, action_id: randomUUID() } }, { ...req, identity: { ...req.identity, action_index: 1 } },
        { ...req, identity: { ...req.identity, node_id: "invalid" } }]) {
        expect(await actor.execute(invalid)).toEqual({ status: Status.Rejected, code: Code.InvalidState });
      }
      expect(env.submitted).toHaveLength(0); expect(env.current()).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      expect(actor.status()).toMatchObject({ active: false, blocked: false, code: null });
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("Inspect业务sync前保留原值，Busy不干扰当前推进且请求隔离", async () => {
    const env = await createStartupDriverInspectionStore(), before = env.current(), actor = new StartupDriver(env.options);
    const entered = startupArmGate(), release = startupArmGate(), original = structuredClone(env.request);
    env.files.beforeSync = async () => { entered.release(); await release.promise; };
    const pending = actor.execute(env.request);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Inspect sync unavailable: ${JSON.stringify(result)}`); })]);
      expect(env.current()).toEqual(before); expect(env.submitted).toHaveLength(0); expect(actor.status().active).toBe(true);
      expect(await actor.execute(env.request)).toEqual({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(env.request, "task_id", randomUUID()); Reflect.set(env.request, "expected_task_version", 99);
      Reflect.set(env.request.identity, "action_id", randomUUID()); Reflect.set(env.request.identity, "node_id", randomUUID());
      Reflect.set(env.request.correlation, "request_id", randomUUID());
      release.release();
      expect(await pending).toMatchObject({ status: Status.Succeeded });
      expect(records(env).at(-1)).toMatchObject({ payload: { parent_node_id: original.identity.node_id },
        correlation: { task_id: original.task_id, action_id: original.identity.action_id, request_id: original.correlation.request_id } });
      expect(actor.status()).toMatchObject({ active: false, blocked: false, code: null });
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null });
      expect(env.submitted).toHaveLength(0);
    } finally { release.release(); await pending; await env.port.close(); await env.dispose(); }
  });

  it("ARM Unknown持久保存原终态，父驱动sticky blocked并保留未知许可和inflight，后续不重发", async () => {
    const env = await createStartupDriverArmStore(TerminalCode.Unknown), before = env.current(), actor = new StartupDriver(env.options), offset = records(env).length;
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked });
      const chain = records(env).slice(offset), reserve = chain[0], terminal = chain.find(record => record.event_type === JournalEventType.DeviceObservation);
      expect(terminal.payload.observation).toEqual(env.observed[0]?.observation);
      expect(terminal.payload.observation.result.result_code).toBe(TerminalCode.Unknown);
      expect(env.current().task).toEqual(reserve.payload.changes[0].replacement);
      expect(env.current().device).toEqual(reserve.payload.changes[1].replacement);
      expect(env.current().task.value.inflight_unit).toMatchObject({ unit_id: env.submitted[0]?.unit_id, operation_id: env.submitted[0]?.operation_id });
      expect(env.current().device.value.armed).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: false } });
      expect(chain.filter(record => record.payload.operation === StartupLifecycleOperation.SettleArm || record.payload.operation === StartupLifecycleOperation.Inspect)).toHaveLength(0);
      const failure = actor.status().code, bytes = Buffer.from(env.files.bytes);
      expect(failure).not.toBeNull(); expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(actor.status()).toMatchObject({ active: false, blocked: true, code: failure });
      expect(env.submitted).toHaveLength(1); expect(env.files.bytes).toEqual(bytes); expect(env.listeners.size).toBe(0);
      replay(env, env.request.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("ARM成功后Inspect sync失败保留已结算Inspect状态，仅重放已持久前缀", async () => {
    const env = await createStartupDriverArmStore(), before = env.current();
    let durablePrefix = Buffer.from(env.files.bytes);
    const actor = new StartupDriver({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        const saved = await env.writer.commit(draft);
        if (draft.event_type === JournalEventType.StartupLifecycleCommitted && "operation" in draft.payload && draft.payload.operation === StartupLifecycleOperation.SettleArm && saved.status === WriteStatus.Durable) durablePrefix = Buffer.from(env.files.bytes);
        return saved;
      },
    } });
    env.files.beforeSync = async () => { if (records(env).at(-1).payload.operation === StartupLifecycleOperation.Inspect) env.files.syncFault = syncFault; };
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.InspectionNotDurable });
      const settle = records(env).find(record => record.payload.operation === StartupLifecycleOperation.SettleArm), after = env.current();
      expect(after.task).toEqual(settle.payload.changes[0].replacement); expect(after.device).toEqual(settle.payload.changes[1].replacement);
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 0, inflight_unit: null,
        progress: { stage: StartupStage.Inspect, completed: false, node_id: env.request.identity.node_id } });
      expect(after.device.value.armed).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
      expect(env.files.bytes.length).toBeGreaterThan(durablePrefix.length);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
      replay(env, env.request.task_id, before.device.entity_id, before.inventories.map(item => item.entity_id), durablePrefix);
    } finally { await env.port.close(); await env.dispose(); }
  });

  it.each([false, true])("SettleArm提交后原会话变化（generation=%s），保留ARM结果但阻塞Inspect", async generation => {
    const env = await createStartupDriverArmStore(); let epoch = 1;
    const actor = new StartupDriver({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }), store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        const saved = await env.writer.commit(draft);
        if (draft.event_type === JournalEventType.StartupLifecycleCommitted && "operation" in draft.payload && draft.payload.operation === StartupLifecycleOperation.SettleArm && saved.status === WriteStatus.Durable) {
          if (generation) env.changeGeneration(); else epoch = 2;
        }
        return saved;
      },
    } });
    try {
      const result = await actor.execute(env.request);
      expect(result).toMatchObject({ status: Status.Blocked });
      if (result.status !== Status.Blocked) throw new Error("Blocked startup session required.");
      expect([Code.StorageEpochChanged, Code.CommunicationGenerationChanged]).toContain(result.code);
      const chain = records(env), settle = chain.find(record => record.payload.operation === StartupLifecycleOperation.SettleArm);
      expect(settle).toBeDefined(); expect(env.current().task).toEqual(settle.payload.changes[0].replacement);
      expect(env.current().device).toEqual(settle.payload.changes[1].replacement);
      expect(env.current().device.value.armed).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(env.current().task.value.progress).toMatchObject({ stage: StartupStage.Inspect, node_id: env.request.identity.node_id });
      expect(chain.filter(record => record.payload.operation === StartupLifecycleOperation.Inspect)).toHaveLength(0);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(actor.status()).toMatchObject({ active: false, blocked: true, code: result.code });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("ARM结算后其他调用方已提交Inspect，父驱动阻塞而不把并发推进当作自己的完成", async () => {
    const env = await createStartupDriverArmStore(), external_id = randomUUID();
    const actor = new StartupDriver({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        const result = await env.writer.commit(draft);
        if (draft.event_type === JournalEventType.StartupLifecycleCommitted && "operation" in draft.payload && draft.payload.operation === StartupLifecycleOperation.SettleArm && result.status === WriteStatus.Durable) {
          const external = prepareStartupInspectionCommit({ ...env.current(), now_ms: env.options.now() },
            { ...startupInspectionIdentity(), commit_id: external_id, parent_node_id: env.request.identity.node_id });
          expect((await env.writer.commit(external)).status).toBe(WriteStatus.Durable);
        }
        return result;
      },
    } });
    try {
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StateChanged });
      const inspections = records(env).filter(record => record.payload.operation === StartupLifecycleOperation.Inspect);
      expect(inspections).toHaveLength(1); expect(inspections[0].payload.commit_id).toBe(external_id);
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null });
      expect(env.submitted).toHaveLength(1); expect(env.listeners.size).toBe(0);
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("Inspect真实writer对同draft二次返回AlreadyCommitted，父驱动接受同身份回执", async () => {
    const env = await createStartupDriverInspectionStore(), offset = records(env).length;
    const actor = new StartupDriver({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        expect(draft).toMatchObject({ event_type: JournalEventType.StartupLifecycleCommitted, payload: { operation: StartupLifecycleOperation.Inspect } });
        const first = await env.writer.commit(draft);
        expect(first.status).toBe(WriteStatus.Durable);
        const second = await env.writer.commit(draft);
        expect(second.status).toBe(WriteStatus.AlreadyCommitted);
        if ((first.status !== WriteStatus.Durable) || second.status !== WriteStatus.AlreadyCommitted) throw new Error("Same Inspect receipt required.");
        expect(second.receipt).toEqual(first.receipt); return second;
      },
    } });
    try {
      const result = await actor.execute(env.request);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task,
        receipt: { event_id: records(env).at(-1).event_id, storage_epoch: 1 } });
      expect(records(env).slice(offset)).toHaveLength(1); expect(env.submitted).toHaveLength(0);
      expect(actor.status()).toMatchObject({ active: false, blocked: false, code: null, stage: StartupStage.Done });
      replay(env, env.request.task_id, env.input.device.entity_id, env.current().inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.dispose(); }
  });

  it("平台版本缺失时按平台、X、Y、Z 刷新并交接，查询保持液路和库存", async () => {
    const base = createWaterPositionContext(), startup = createStartupInspectionCommitInput([{ action: ActionType.Water, target_tube: 0, volume_ml: 0.0025 }]);
    const env = await waterPositionRuntime(true, { accepted_only: true, missing_versions: true, syringe_position: 0, prepare_valve: true }, { ...base, task: startup.task });
    try {
      const before = env.current(), offset = records(env).length, request = startupDriverRequest(before.task);
      expect(before.device.value.platform_version).toBeNull();
      const result = await new StartupDriver({ ...env.options, next_id: randomUUID }).execute(request);
      expect(result).toMatchObject({ status: Status.Succeeded, task: { value: { action_index: 1, pause: null } } });
      const queries = records(env).slice(offset).filter(row => row.event_type === JournalEventType.SendIntent && row.payload.command.operation === NativeOperation.State);
      expect(queries.map(row => row.payload.command.params.resource)).toEqual([DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.System]);
      expect(env.current().device.value.liquid_path).toEqual(before.device.value.liquid_path);
      for (const inventory of env.input.inventories) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      replay(env, request.task_id, before.device.entity_id, env.input.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.files.close(); }
  }, 30000);

  it("真实 Worker 对无参考 Z 按两板 ENABLE、ARM、HOME、STATE 次序恢复资源版本并交接", async () => {
    const base = createWaterPositionContext(), startup = createStartupInspectionCommitInput([{ action: ActionType.Water, target_tube: 0, volume_ml: 0.0025 }]);
    const env = await waterPositionRuntime(true, { accepted_only: true, unreferenced_z: true, missing_versions: true, syringe_position: 0, prepare_valve: true }, { ...base, task: startup.task });
    try {
      const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer,
        device_id: env.input.device.entity_id, snapshot_refs: env.options.snapshot_refs });
      await commands.execute({ operation: NativeOperation.Capabilities, params: { page: 3 } }, true);
      for (const resource of [DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const)
        await commands.execute({ operation: NativeOperation.State, params: { resource } }, true);
      const before = env.current(), offset = records(env).length;
      expect(before.device.value.resources.Z.reference.value).toBe(ReferenceKind.None);
      expect(before.device.value.z_home_capability).toMatchObject({ verified: true, generation: before.device.value.communication_generation });
      const request = startupDriverRequest(before.task), actor = new StartupDriver({ ...env.options, next_id: randomUUID });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Succeeded });
      const after = env.current(), chain = records(env).slice(offset);
      const intents = chain.filter(record => record.event_type === JournalEventType.SendIntent).map(record => record.payload.command);
      expect(intents.map(command => command.operation)).toEqual([NativeOperation.State, NativeOperation.Disarm, NativeOperation.Enable, NativeOperation.Enable,
        NativeOperation.Arm, NativeOperation.Home, NativeOperation.State]);
      expect(intents[0].params.resource).toBe(DeviceResource.System);
      expect(intents.slice(2, 4).map(command => command.params.board)).toEqual([Board.B1, Board.B2]);
      expect(intents.at(-1).params.resource).toBe(DeviceResource.Z);
      const home = chain.find(record => record.payload.changes?.[0]?.replacement.value.inflight_unit?.command.operation === NativeOperation.Home);
      expect(home.payload.changes[1].replacement.value.resources.Z.resource_version).toBeNull();
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, inflight_unit: null });
      expect(after.device.value.resources.Z).toMatchObject({ resource_version: 2, reference: { value: ReferenceKind.Home }, position: { value: 0 }, board_position: { value: 0 } });
      expect(chain.at(-1).payload.action_result.progress.dependency_versions.resource_versions.Z).toBe(2);
      replay(env, request.task_id, before.device.entity_id, env.input.inventories.map(item => item.entity_id));
    } finally { await env.port.close(); await env.files.close(); }
  }, 30000);
});
