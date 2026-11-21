import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { WaterDispenseDriver } from "../../src/application/tasks/transfer/water-dispense-driver.js";
import { WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { WaterPositionExecutionCode, WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

type Environment = Awaited<ReturnType<typeof waterPositionRuntime>>;
async function setup(worker = true, zero = false) {
  const env = await waterPositionRuntime(worker, { prepare_valve: true, syringe_position: 100, ...(zero ? { z: 0, target_xy: true, missing_versions: true } : {}) });
  const request = { task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: { request_id: randomUUID() } };
  const options = { ...env.options, next_id: randomUUID };
  return { ...env, request, driverOptions: options, driver: new WaterDispenseDriver(options) };
}
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function intents(env: Environment) {
  return records(env).filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.task_id === env.input.task.entity_id);
}
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };
describe("加水目标管排液阶段驱动", () => {
  it.each([false, true])("独立模拟 Pico 一次完成定位、排液和抬针并重放（零位移=%s）", async zero => {
    const env = await setup(true, zero);
    try {
      const result = await env.driver.execute(env.request);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      expect(env.current().task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "100", reserved_steps: "0" }],
        progress: { completed: false, delivered_steps: "100", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } } });
      const device = env.current().device.value;
      expect(device.resources.Z.position.value).toBe(0); expect(device.resources.SYRINGE.position.value).toBe(0);
      expect(device.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" } } });
      expect(device.liquid_path.last_source).toEqual(env.input.device.value.liquid_path.last_source);
      expect(device.liquid_path.last_completed_action).toEqual(env.input.device.value.liquid_path.last_completed_action);
      expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
      const sent = intents(env), operations = sent.map(record => record.payload.command.operation);
      expect(operations).toEqual(zero
        ? [NativeOperation.State, NativeOperation.MoveZ, NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.MoveZ]
        : [NativeOperation.MoveZ, NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ, NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.MoveZ]);
      expect(new Set(sent.map(record => record.payload.operation_id)).size).toBe(sent.length);
      expect(sent.every(record => record.correlation.request_id === env.request.correlation.request_id)).toBe(true);
      const pump = records(env).find(record => record.event_type === JournalEventType.DeviceObservation && record.payload.observation.result?.operation === NativeOperation.PumpMove);
      expect(pump.payload.observation.result).toMatchObject({ result_code: TerminalCode.Ok, effect: Effect.Full, payload: { requested_steps: -100, sent_steps: -100, board_delta: -100 } });
      expect(env.driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Done }); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("预留同步前保持旧状态，拒绝忙碌请求并隔离外部输入", async () => {
    const env = await setup(), entered = gate(), released = gate(), originalHash = env.driverOptions.snapshot_refs.layout_hash;
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.driver.execute(env.request);
    try {
      await entered.promise; expect(intents(env)).toHaveLength(0); expect(env.current().task).toEqual(env.input.task);
      expect(await env.driver.execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(env.request.identity, "node_id", fixtureId(1999)); Reflect.set(env.driverOptions.snapshot_refs, "layout_hash", "0".repeat(64));
      released.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(intents(env).every(record => record.payload.snapshot_refs.layout_hash === originalHash)).toBe(true);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 30000);
  it("旧版本、错误子节点及非入口阶段在派发前拒绝", async () => {
    const env = await setup();
    try {
      const bytes = Buffer.from(env.files.bytes);
      for (const request of [{ ...env.request, expected_task_version: 1 }, { ...env.request, identity: { ...env.request.identity, node_id: fixtureId(1999) } }]) {
        expect(await env.driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      }
      expect(env.files.bytes).toEqual(bytes); expect(env.driver.status().blocked).toBe(false);
      await env.motion(); const after = Buffer.from(env.files.bytes);
      expect(await env.driver.execute({ ...env.request, expected_task_version: env.current().task.value.task_version })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.files.bytes).toEqual(after);
    } finally { await env.port.close(); }
  });
  it("首个预留同步失败后保留旧实体并阻塞后续执行", async () => {
    const env = await setup();
    try {
      env.files.syncFault = syncFault;
      expect(await env.driver.execute(env.request)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.ReserveNotDurable });
      expect(env.current().task).toEqual(env.input.task); expect(env.current().device).toEqual(env.input.device); expect(intents(env)).toHaveLength(0);
      expect(await env.driver.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(env.driver.status().code).toBe(WaterPositionExecutionCode.ReserveNotDurable);
    } finally { await env.port.close(); }
  });
  it.each([SimulationEffectOperation.Valve, SimulationEffectOperation.Pump])("%s 预留同步失败后不派发本阶段及后续阶段", async operation => {
    const env = await setup();
    try {
      env.files.beforeSync = async () => {
        const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === operation && record.payload.phase === EffectCommitPhase.Reserve) env.files.syncFault = syncFault;
      };
      expect(await env.driver.execute(env.request)).toMatchObject({ status: Status.Blocked, code: "reserve_not_durable" });
      expect(env.current().task.value.progress).toMatchObject({ completed: false, transfer_progress: { stage: operation === SimulationEffectOperation.Valve ? TransferStage.Valve : TransferStage.Pump } });
      const sent = intents(env).map(record => record.payload.command.operation);
      expect(sent).not.toContain(NativeOperation.PumpMove); if (operation === SimulationEffectOperation.Valve) expect(sent).not.toContain(NativeOperation.Valve);
      expect(env.current().device.value.resources.Z.position.value).not.toBe(0);
      expect(env.current().task.value.budgets).toEqual(env.input.task.value.budgets);
    } finally { await env.port.close(); }
  });
  it("查询刷新同步失败后不继续平移或排液", async () => {
    const env = await setup();
    try {
      env.files.beforeSync = async () => { if (records(env).at(-1).event_type === JournalEventType.TaskPositionRefreshed) env.files.syncFault = syncFault; };
      expect(await env.driver.execute(env.request)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.RefreshNotDurable });
      expect(intents(env).map(record => record.payload.command.operation)).toEqual([NativeOperation.MoveZ, NativeOperation.State]);
      expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Move } });
    } finally { await env.port.close(); }
  });
  it("没有定位关联且缺少初始 Z 版本时停止", async () => {
    const env = await waterPositionRuntime(false, { missing_versions: true, prepare_valve: true, syringe_position: 100 });
    try {
      const driver = new WaterDispenseDriver({ ...env.options, next_id: randomUUID });
      expect(await driver.execute({ task_id: env.input.task.entity_id, expected_task_version: env.input.task.value.task_version,
        identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: {} })).toMatchObject({ status: Status.Blocked, code: PauseReason.DeviceNotReady });
      expect(intents(env)).toHaveLength(0); expect(env.current().task).toEqual(env.input.task);
    } finally { await env.port.close(); }
  });
  it("阶段间额外查询发布后停止并保留新状态", async () => {
    const env = await setup(); let injected = false;
    const store: SimulationBusinessPort = { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
      readInventory: env.writer.readInventory.bind(env.writer), async commit(draft) {
        const result = await env.writer.commit(draft);
        if (!injected && draft.event_type === JournalEventType.EffectCommitted && "operation" in draft.payload
          && draft.payload.operation === SimulationEffectOperation.Position && draft.payload.phase === EffectCommitPhase.Settle) {
          injected = true; const position_operation_id = draft.correlation.operation_id;
          if (!position_operation_id) throw new Error("Position operation unavailable.");
          expect((await env.query.execute({ ...env.queryRequest(), position_operation_id, position_commit_id: draft.commit_id })).status).toBe(WaterPositionExecutionStatus.Succeeded);
        }
        return result;
      } };
    try {
      const driver = new WaterDispenseDriver({ ...env.driverOptions, store });
      expect(await driver.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StateChanged });
      expect(injected).toBe(true); expect(intents(env).map(record => record.payload.command.operation)).toEqual([NativeOperation.MoveZ, NativeOperation.State]);
      expect(env.current().device.value.platform_version).not.toBeNull(); expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Move } });
      replay(env);
    } finally { await env.port.close(); }
  });
});
