import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { AddDispenseDriver } from "../../src/application/tasks/transfer/add-dispense-driver.js";
import { prepareAddBatchFinishCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutionCode } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { PumpContextErrorCode } from "../../src/application/actions/pump-context-support.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { addTargetPositionRuntime } from "../fixtures/add-target-position.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
async function setup() {
  const env = await addTargetPositionRuntime(), input = env.current(), parent = input.task.value.progress;
  if (!parent || !("transfer_progress" in parent) || !parent.transfer_progress) throw new Error("Target batch required.");
  await env.command({ operation: NativeOperation.Ping, params: {} });
  const options = { ...env.options, next_id: randomUUID }, request = { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
    identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.transfer_progress.node_id }, correlation: { request_id: randomUUID() } };
  const offset = env.files.bytes.toString("utf8").trimEnd().split("\n").length;
  return { ...env, driverOptions: options, driver: new AddDispenseDriver(options), driverRequest: request, offset };
}
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function intents(env: Runtime) { return records(env).slice(env.offset).filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.task_id === env.input.task.entity_id); }
function inventories(env: Runtime) { return env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id)); }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2); for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected add dispense driver failure.", write_outcome: WriteOutcome.Uncertain };
function unknownPump(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
describe("添加目标排液连续驱动", () => {
  it("实际取液后一次完成目标定位、查询、排液和抬针，继续批次收尾并重放", async () => {
    const env = await setup();
    try {
      const before = env.current(), stock = inventories(env), result = await env.driver.execute(env.driverRequest);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      const current = env.current(); expect(current.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null,
        budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { stage: AddStage.Dispense, completed: false, delivered_steps: "100", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } } });
      expect(current.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" } } });
      expect(current.task.value.progress?.dependency_versions.sources).toEqual(before.task.value.progress!.dependency_versions.sources);
      expect(current.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(current.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
      expect(inventories(env)).toEqual(stock);
      const sent = intents(env); expect(sent.map(record => record.payload.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ, NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.MoveZ]);
      expect(new Set(sent.map(record => record.payload.operation_id)).size).toBe(sent.length); expect(sent.every(record => record.correlation.request_id === env.driverRequest.correlation.request_id)).toBe(true);
      const anchor = records(env).filter(record => record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Position && record.payload.phase === EffectCommitPhase.Settle).at(-1);
      expect(result.position_anchor).toEqual({ position_operation_id: anchor.correlation.operation_id, position_commit_id: anchor.payload.commit_id });
      expect(env.driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Done }); replay(env);
      const parent = current.task.value.progress!;
      const finish = prepareAddBatchFinishCommit(current, { parent_node_id: parent.node_id, transfer_node_id: env.driverRequest.identity.node_id,
        clean_node_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(finish)).status).toBe(WriteStatus.Durable); expect(env.current().task.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("旧版本、错误子节点及错误预算在发送前拒绝", async () => {
    const env = await setup();
    try {
      const bytes = Buffer.from(env.files.bytes);
      for (const request of [{ ...env.driverRequest, expected_task_version: 1 }, { ...env.driverRequest, identity: { ...env.driverRequest.identity, node_id: randomUUID() } }])
        expect(await env.driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const task = structuredClone(env.current().task); Reflect.set(task.value.budgets[0]!, "reserved_steps", "99");
      const driver = new AddDispenseDriver({ ...env.driverOptions, store: { readTask: () => task, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.driver.status().blocked).toBe(false); expect(driver.status().blocked).toBe(false); expect(intents(env)).toHaveLength(0); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 60000);
  it("首次推进同步前保持原状态，忙碌及外部修改保持隔离", async () => {
    const env = await setup(), entered = gate(), released = gate(), before = env.current(), originalHash = env.driverOptions.snapshot_refs.layout_hash;
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.driver.execute(env.driverRequest);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Sync gate unavailable: ${JSON.stringify(result)}`); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(intents(env)).toHaveLength(0);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(env.driverRequest.identity, "node_id", randomUUID()); Reflect.set(env.driverOptions.snapshot_refs, "layout_hash", "0".repeat(64));
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(intents(env).every(record => record.payload.snapshot_refs.layout_hash === originalHash)).toBe(true); replay(env);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it("首个推进同步失败保留原实体并阻塞驱动", async () => {
    const env = await setup();
    try { const before = env.current(); env.files.syncFault = fault;
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.AdvanceNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(intents(env)).toHaveLength(0);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it.each([SimulationEffectOperation.Valve, SimulationEffectOperation.Pump])("%s 预留同步失败后不再发送", async operation => {
    const env = await setup();
    try {
      const before = env.current(), stock = inventories(env); env.files.beforeSync = async () => { const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === operation && record.payload.phase === EffectCommitPhase.Reserve) env.files.syncFault = fault; };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterValveExecutionCode.ReserveNotDurable });
      expect(intents(env).map(record => record.payload.command.operation)).not.toContain(NativeOperation.PumpMove);
      if (operation === SimulationEffectOperation.Valve) expect(intents(env).map(record => record.payload.command.operation)).not.toContain(NativeOperation.Valve);
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); expect(inventories(env)).toEqual(stock);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("原锚点查询刷新失败阻止目标平移和排液", async () => {
    const env = await setup();
    try { env.files.beforeSync = async () => { if (records(env).at(-1).event_type === JournalEventType.TaskPositionRefreshed) env.files.syncFault = fault; };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.RefreshNotDurable });
      expect(intents(env).map(record => record.payload.command.operation)).toEqual([NativeOperation.State]);
      expect(env.current().task.value.progress).toMatchObject({ transfer_progress: { stage: TransferStage.Move } });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 排液保留原预留和预算，不再抬针", async () => {
    const env = await setup();
    try {
      const before = env.current(), stock = inventories(env), driver = new AddDispenseDriver({ ...env.driverOptions, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.current().device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(inventories(env)).toEqual(stock);
      expect(intents(env).at(-1).payload.command.operation).toBe(NativeOperation.PumpMove); expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
