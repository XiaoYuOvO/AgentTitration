import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { DropwiseDispenseDriver } from "../../src/application/tasks/transfer/dropwise-dispense-driver.js";
import { DropwiseDispenseExecutionCode as Code, DropwiseDispenseExecutionStatus as Status } from "../../src/application/tasks/transfer/dropwise-dispense-execution.js";
import { DropwiseDispensePumpContext, DropwiseIntervalDecisionKind } from "../../src/application/tasks/transfer/dropwise-dispense-pump-context.js";
import { prepareDropwiseBatchFinishCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { dropwiseDispenseDriverRuntime as setup, dropwiseNextDispenseDriverRuntime as setupNext } from "../fixtures/dropwise-dispense-driver.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Pick<Runtime, "files">) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function intents(env: Runtime) {
  return records(env).slice(env.offset).filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.task_id === env.input.task.entity_id);
}
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
  for (const inventory of env.inventories()) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise dispense driver failure.", write_outcome: WriteOutcome.Uncertain };
function unknownPump(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const current = views(env), reserved = records(env).filter(record => record.event_type === JournalEventType.EffectCommitted
    && record.payload.operation === SimulationEffectOperation.Pump && record.payload.phase === EffectCommitPhase.Reserve).at(-1);
  expect(current.task).toEqual(reserved.payload.changes[0].replacement); expect(current.device).toEqual(reserved.payload.changes[1].replacement);
  expect(reserved.payload.changes).toHaveLength(2);
  expect(current.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.Dispense,
    portion_delivered_steps: "0", delivered_steps: "0", pending_unit_id: expect.any(String),
    transfer_progress: { stage: TransferStage.Pump, selected_steps: "2", confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.inventories).toEqual(before.inventories);
  expect(current.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown, syringe_contents: {
    knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } } });
  expect(intents(env).at(-1).payload.command.operation).toBe(NativeOperation.PumpMove);
}

async function waiting() {
  const base = await setupNext();
  try {
    const env = base.bindDriver(), deadline_at = parent(base.interval).deadline_at!;
    env.setNow(Date.parse(deadline_at) - 1);
    expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Waiting, task: env.current().task, deadline_at, remaining_ms: 1 });
    return { ...env, deadline_at, deadline: Date.parse(deadline_at) };
  } catch (error) { await base.close(); throw error; }
}

describe("滴加目标排液连续驱动", () => {
  it.each([false, true])("从Target/Lift连续排液至Dispense/Done，保存计量、余液、库存及抬针关联后收尾重放（实际补取=%s）", async completed_intake => {
    const env = await setup(completed_intake);
    try {
      const before = views(env);
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.Target, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
        transfer_progress: { stage: TransferStage.Lift, selected_steps: "2", confirmed_steps: "0" } });
      if (completed_intake) expect(records(env).some(record => record.event_type === JournalEventType.EffectCommitted
        && record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Settle)).toBe(true);
      const result = await env.driver.execute(env.driverRequest);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      const current = views(env);
      expect(current.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, budgets: [{ used_steps: "2", reserved_steps: "0" }],
        progress: { stage: DropwiseStage.Dispense, completed: false, portion_index: 0, portion_delivered_steps: "2", delivered_steps: "2", pending_unit_id: null,
          transfer_progress: { node_id: env.driverRequest.identity.node_id, stage: TransferStage.Done, selected_steps: "2", confirmed_steps: "2", pending_unit_id: null } } });
      expect(parent(current).deadline_at).toBe(new Date(env.options.now() + current.task.value.snapshot.actions.dropwise_interval_ms).toISOString());
      expect(current.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: {
        ...before.device.value.liquid_path.syringe_contents.value, volume_nl: { numerator: "1051", denominator: "2" } } });
      expect(current.inventories).toEqual(before.inventories);
      expect(parent(current).dependency_versions.sources).toEqual(parent(before).dependency_versions.sources);
      expect(current.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source);
      expect(current.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
      const sent = intents(env);
      expect(sent.filter(record => record.payload.command.operation !== NativeOperation.State).map(record => record.payload.command.operation))
        .toEqual([NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.MoveZ]);
      expect(sent.find(record => record.payload.command.operation === NativeOperation.PumpMove).payload.command.params).toMatchObject({ delta_steps: -2 });
      expect(new Set(sent.map(record => record.payload.operation_id)).size).toBe(sent.length);
      expect(sent.every(record => record.correlation.request_id === env.driverRequest.correlation.request_id)).toBe(true);
      const anchor = records(env).filter(record => record.event_type === JournalEventType.EffectCommitted
        && record.payload.operation === SimulationEffectOperation.Position && record.payload.phase === EffectCommitPhase.Settle).at(-1);
      expect(result.position_anchor).toEqual({ position_operation_id: anchor.correlation.operation_id, position_commit_id: anchor.payload.commit_id });
      expect(env.driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Done, deadline_at: null }); replay(env);
      const finish = prepareDropwiseBatchFinishCommit(env.current(), { parent_node_id: parent(current).node_id, transfer_node_id: env.driverRequest.identity.node_id,
        clean_node_id: null, commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(finish)).status).toBe(WriteStatus.Durable);
      expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.Interval, completed: false, portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2",
        deadline_at: parent(current).deadline_at, transfer_progress: null }); replay(env);
    } finally { await env.close(); }
  }, 60000);

  it("真实下一份deadline-1先定位切阀再Waiting，重复早到零日志零submit，身份拒绝保留会话且同实例恰好到期成功", async () => {
    const base = await setupNext();
    try {
      const env = base.bindDriver(), deadline_at = parent(base.interval).deadline_at!, deadline = Date.parse(deadline_at);
      expect(parent(base.interval)).toMatchObject({ stage: DropwiseStage.Interval, delivered_steps: "2", portion_index: 1 });
      expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.Target, deadline_at, transfer_progress: { stage: TransferStage.Lift } });
      env.setNow(deadline - 1);
      const result = await env.driver.execute(env.driverRequest);
      expect(result).toMatchObject({ status: Status.Waiting, task: env.current().task, deadline_at, remaining_ms: 1 });
      expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.Dispense, delivered_steps: "2", portion_delivered_steps: "0", deadline_at,
        transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null } });
      expect(env.current().task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "2", reserved_steps: "2" }] });
      expect(intents(env).map(record => record.payload.command.operation)).toContain(NativeOperation.Valve);
      expect(intents(env).map(record => record.payload.command.operation)).not.toContain(NativeOperation.PumpMove);
      expect(env.driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Pump, deadline_at });
      await env.pauseHeartbeat();
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), commit = vi.spyOn(env.writer, "commit");
      const request = env.request();
      for (let index = 0; index < 2; index++) expect(await env.driver.execute(request)).toMatchObject({ status: Status.Waiting, task: before.task, deadline_at, remaining_ms: 1 });
      expect(await env.driver.execute({ ...request, identity: { ...request.identity, node_id: randomUUID() } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.driver.status()).toMatchObject({ blocked: false, deadline_at });
      expect(await env.driver.execute(request)).toMatchObject({ status: Status.Waiting, deadline_at, remaining_ms: 1 });
      expect(submit).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(views(env)).toEqual(before);
      env.setNow(deadline); env.resumeHeartbeat();
      expect(await env.driver.execute(env.request())).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      expect(parent(env.current())).toMatchObject({ stage: DropwiseStage.Dispense, portion_index: 1, portion_delivered_steps: "2", delivered_steps: "4",
        deadline_at: new Date(deadline + env.current().task.value.snapshot.actions.dropwise_interval_ms).toISOString(), transfer_progress: { stage: TransferStage.Done, confirmed_steps: "2" } });
      expect(env.current().task.value.budgets).toMatchObject([{ used_steps: "4", reserved_steps: "0" }]);
      expect(env.inventories()).toEqual(before.inventories); expect(submit.mock.calls.filter(([descriptor]) => descriptor.command.operation === NativeOperation.PumpMove)).toHaveLength(1); replay(env);
    } finally { await base.close(); }
  }, 60000);

  it("新实例从已发布Dispense/Pump接管原Waiting并恰好到期完成", async () => {
    const env = await waiting();
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      const driver = new DropwiseDispenseDriver(env.driverOptions);
      expect(await driver.execute(env.request())).toMatchObject({ status: Status.Waiting, task: before.task, deadline_at: env.deadline_at, remaining_ms: 1 });
      expect(driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Pump, deadline_at: env.deadline_at });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      env.setNow(env.deadline); env.resumeHeartbeat();
      expect(await driver.execute(env.request())).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      expect(parent(env.current())).toMatchObject({ portion_delivered_steps: "2", delivered_steps: "4", transfer_progress: { stage: TransferStage.Done } });
      expect(intents(env).filter(record => record.payload.command.operation === NativeOperation.PumpMove)).toHaveLength(1); replay(env);
    } finally { await env.close(); }
  }, 60000);

  it("真实首份排空后由IntakeDriver补取，逻辑耗时抵扣原deadline，目标驱动直接Ready且不重计", async () => {
    const base = await setupNext(true);
    try {
      const deadline_at = parent(base.interval).deadline_at!, deadline = Date.parse(deadline_at), stock = base.inventories();
      expect(base.interval.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(parent(base.current())).toMatchObject({ stage: DropwiseStage.Source, deadline_at, batch_index: 1, transfer_progress: null });
      base.setNow(deadline - 1);
      base.files.beforeSync = async () => { base.tick(Math.ceil(base.current().task.value.snapshot.actions.dropwise_interval_ms / 3)); };
      await base.prepareIntake(); base.files.beforeSync = null;
      expect(base.current().now_ms).toBeGreaterThan(deadline);
      expect(base.options.now()).toBe(base.current().now_ms);
      expect(parent(base.current())).toMatchObject({ stage: DropwiseStage.Aspirate, deadline_at, portion_delivered_steps: "0", delivered_steps: "2",
        transfer_progress: { stage: TransferStage.Done, selected_steps: "21", confirmed_steps: "21" } });
      expect(base.inventories()).not.toEqual(stock);
      await base.prepareTarget(); const env = base.bindDriver(), before = views(env), success_ms = env.current().now_ms;
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.Target, deadline_at, transfer_progress: { stage: TransferStage.Lift } });
      const carried = records(env).filter(record => record.payload.changes?.[0]?.replacement?.value?.progress?.portion_index === 1);
      expect(carried.length).toBeGreaterThan(8);
      for (const record of carried) {
        const value = record.payload.changes[0].replacement.value;
        expect(value.progress.deadline_at).toBe(deadline_at);
        if (value.inflight_unit) expect(value.inflight_unit.next_progress.deadline_at).toBe(deadline_at);
      }
      let ready = false;
      env.files.beforeSync = async () => {
        const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Pump
          && record.payload.phase === EffectCommitPhase.Reserve) {
          expect(DropwiseDispensePumpContext.inspectInterval(env.current())).toEqual({ kind: DropwiseIntervalDecisionKind.Ready });
          expect(parent(env.current()).deadline_at).toBe(deadline_at); ready = true;
        }
      };
      expect((await env.driver.execute(env.driverRequest)).status).toBe(Status.Succeeded);
      expect(ready).toBe(true); env.files.beforeSync = null;
      expect(parent(env.current())).toMatchObject({ portion_index: 1, portion_delivered_steps: "2", delivered_steps: "4",
        deadline_at: new Date(success_ms + env.current().task.value.snapshot.actions.dropwise_interval_ms).toISOString(), transfer_progress: { stage: TransferStage.Done } });
      expect(env.current().task.value.budgets).toMatchObject([{ used_steps: "4", reserved_steps: "0" }]);
      expect(env.current().device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "475", denominator: "1" });
      expect(env.inventories()).toEqual(before.inventories); replay(env);
    } finally { base.files.beforeSync = null; await base.close(); }
  }, 60000);

  it("初始旧版本、错误身份和预算在发送前拒绝，普通拒绝后原实例可重试", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      for (const request of [{ ...env.driverRequest, expected_task_version: 1 },
        { ...env.driverRequest, identity: { ...env.driverRequest.identity, node_id: randomUUID() } }])
        expect(await env.driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const task = structuredClone(before.task); Reflect.set(task.value.budgets[0]!, "reserved_steps", "1");
      const driver = new DropwiseDispenseDriver({ ...env.driverOptions, store: { readTask: () => task, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(driver.status().blocked).toBe(false); expect(env.driver.status().blocked).toBe(false);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(intents(env)).toHaveLength(0);
      env.resumeHeartbeat(); expect((await env.driver.execute(env.driverRequest)).status).toBe(Status.Succeeded);
    } finally { await env.close(); }
  }, 60000);

  it("首次同步前保持任务、设备及库存旧值，忙碌请求与请求和快照外部修改隔离", async () => {
    const env = await setup(), entered = gate(), released = gate();
    let pending: ReturnType<DropwiseDispenseDriver["execute"]> | null = null;
    try {
      await env.pauseHeartbeat(); const before = views(env), hash = env.driverOptions.snapshot_refs.layout_hash, request_id = env.driverRequest.correlation.request_id;
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const executing = env.driver.execute(env.driverRequest); pending = executing;
      await Promise.race([entered.promise, executing.then(result => { throw new Error(`Sync gate unavailable: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(intents(env)).toHaveLength(0);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(env.driverRequest.identity, "node_id", randomUUID()); Reflect.set(env.driverRequest.correlation, "request_id", randomUUID());
      Reflect.set(env.driverOptions.snapshot_refs, "layout_hash", "0".repeat(64));
      released.release(); env.resumeHeartbeat(); expect((await executing).status).toBe(Status.Succeeded);
      const sent = intents(env); expect(sent.length).toBeGreaterThanOrEqual(5);
      expect(sent.every(record => record.payload.snapshot_refs.layout_hash === hash && record.correlation.request_id === request_id)).toBe(true); replay(env);
    } finally { released.release(); try { await pending; } finally { env.files.beforeSync = null; await env.close(); } }
  }, 60000);

  it("首个推进同步失败保持实体原值并阻塞，零业务发送", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env); env.files.syncFault = fault;
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.AdvanceNotDurable });
      expect(views(env)).toEqual(before); expect(intents(env)).toHaveLength(0);
      expect(env.driver.status()).toMatchObject({ active: false, blocked: true, code: WaterPositionExecutionCode.AdvanceNotDurable });
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);

  it("泵reserve同步失败保留原计量、预算和内容，停止发泵及抬针", async () => {
    const env = await setup();
    try {
      const before = views(env);
      env.files.beforeSync = async () => {
        const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Pump
          && record.payload.phase === EffectCommitPhase.Reserve) env.files.syncFault = fault;
      };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPumpExecutionCode.ReserveNotDurable });
      const current = views(env);
      expect(current.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Dispense, portion_delivered_steps: "0", delivered_steps: "0",
        pending_unit_id: null, transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: null } } });
      expect(current.task.value.budgets).toEqual(before.task.value.budgets); expect(current.inventories).toEqual(before.inventories);
      expect(current.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      const sent = intents(env); expect(sent.at(-1).payload.command.operation).toBe(NativeOperation.Valve);
      expect(sent.map(record => record.payload.command.operation)).not.toContain(NativeOperation.PumpMove);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { env.files.beforeSync = null; await env.close(); }
  }, 60000);

  it("泵settle同步失败保留两实体已发布预留、预算及精确内容候选，停止抬针", async () => {
    const env = await setup();
    try {
      const before = views(env);
      env.files.beforeSync = async () => {
        const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Pump
          && record.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault;
      };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPumpExecutionCode.SettleNotDurable });
      expectReserved(env, before);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { env.files.beforeSync = null; await env.close(); }
  }, 60000);

  it("UNKNOWN泵终态保留两实体预留及未知内容，不结算、不抬针且完整重放", async () => {
    const env = await setup();
    try {
      const before = views(env), driver = new DropwiseDispenseDriver({ ...env.driverOptions, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expectReserved(env, before); replay(env);
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);

  it.each([Code.StorageEpochChanged, Code.CommunicationGenerationChanged])("Waiting跨代次%s后阻塞，原期限和实体不变且零日志零发送", async code => {
    const env = await waiting();
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      if (code === Code.StorageEpochChanged) {
        const authorization = env.policy.authorization();
        vi.spyOn(env.policy, "authorization").mockReturnValue({ ...authorization, storage_epoch: authorization.storage_epoch + 1 });
      } else {
        const snapshot = env.port.snapshot();
        vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() });
      }
      expect(await env.driver.execute(env.request())).toMatchObject({ status: Status.Blocked, code });
      expect(env.driver.status()).toMatchObject({ active: false, blocked: true, code, stage: TransferStage.Pump });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      expect(await env.driver.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);

  it("真实commitRecovery后新driver拒绝Interrupted旧候选及更新版本候选，不放行过期Pump", async () => {
    const env = await waiting();
    try {
      await env.pauseHeartbeat(); const before = views(env), candidate = env.request(), source = replay(env), files = new MemoryJournalFiles();
      const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary,
        storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      env.setNow(env.deadline);
      expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
      const task = writer.readTask(before.task.entity_id)!, device = writer.readDevice(before.device.entity_id)!, bytes = Buffer.from(files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, progress: before.task.value.progress, budgets: before.task.value.budgets });
      expect(parent({ task }).deadline_at).toBe(env.deadline_at);
      const driver = new DropwiseDispenseDriver({ ...env.driverOptions, store: writer,
        authorization: () => ({ ...env.policy.authorization(), storage_epoch: writer.status().storage_epoch }) });
      for (const request of [candidate, { ...candidate, expected_task_version: task.value.task_version }])
        expect(await driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(driver.status().blocked).toBe(false); expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device);
      for (const inventory of before.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
      expect(files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  }, 60000);
});
