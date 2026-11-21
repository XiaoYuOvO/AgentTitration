import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import type { DispenseExecutionRequest } from "../../src/application/tasks/core/dispense-driver-scope.js";
import { DropwiseIntakeDriver } from "../../src/application/tasks/transfer/dropwise-intake-driver.js";
import { prepareDropwiseIntakeCommit, prepareDropwiseTargetCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import { nominalVolumeNl } from "../../src/domain/numeric.js";
import { dropwiseNextPortionRuntime, dropwiseParent as parent, nextPortionCandidate } from "../fixtures/dropwise-next-portion.js";
import { dropwiseSourcePositionRuntime } from "../fixtures/dropwise-source-position-runtime.js";

type Environment = Pick<Awaited<ReturnType<typeof dropwiseSourcePositionRuntime>>, "files" | "writer" | "port" | "input" | "options" | "current" | "segment" | "policy" | "command">;
function keepAlive(env: Environment) {
  let pending: Promise<void> | null = null, failure: unknown = null, timer: ReturnType<typeof setInterval> | null = null;
  function resumeHeartbeat() {
    if (timer !== null) return;
    timer = setInterval(() => {
      if (pending !== null || failure !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
      pending = env.command({ operation: NativeOperation.Ping, params: {} }).then(() => {}).catch((error: unknown) => { failure = error; }).finally(() => { pending = null; });
    }, 500);
  }
  async function pauseHeartbeat() {
    if (timer !== null) clearInterval(timer); timer = null; await pending;
    if (failure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw failure;
  }
  async function close() { try { await pauseHeartbeat(); } finally { await env.port.close(); } }
  resumeHeartbeat(); return { pauseHeartbeat, resumeHeartbeat, close };
}
function prepareDriver<T extends Environment>(env: T) {
  const input = env.current(), progress = parent(input), transfer = progress.transfer_progress;
  if (!transfer) throw new Error("Source transfer required.");
  const driverOptions = { ...env.options, snapshot_refs: { ...env.options.snapshot_refs }, next_id: randomUUID };
  const driverRequest: DispenseExecutionRequest<ActionType.Dropwise> = { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
    identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: transfer.node_id }, correlation: { request_id: randomUUID() } };
  return { ...env, driverOptions, driverRequest, driver: new DropwiseIntakeDriver(driverOptions), offset: records(env).length };
}
async function setup(fraction = false) {
  const env = await dropwiseSourcePositionRuntime(fraction), heartbeat = keepAlive(env);
  try { await env.command({ operation: NativeOperation.Ping, params: {} }); return { ...prepareDriver(env), ...heartbeat }; }
  catch (error) { await heartbeat.close(); throw error; }
}
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function intents(env: Environment & { offset: number }) {
  return records(env).slice(env.offset).filter(record => record.event_type === JournalEventType.SendIntent && record.correlation.task_id === env.input.task.entity_id);
}
function views(env: Environment) {
  const current = env.current(), source_id = parent(current).dependency_versions.sources[0]?.inventory_id;
  if (!source_id) throw new Error("Grid dependency required.");
  const inventory = env.writer.readInventory(source_id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required.");
  return { task: current.task, device: current.device, inventory: { ...inventory, value: inventory.value } };
}
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(env.input.task.entity_id)).toEqual(env.current().task); expect(source.readDevice(env.input.device.entity_id)).toEqual(env.current().device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function expectReserved(env: Environment & { offset: number }, before: ReturnType<typeof views>) {
  const current = views(env);
  expect(current.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: DropwiseStage.Aspirate,
    portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", pending_unit_id: expect.any(String),
    transfer_progress: { stage: TransferStage.Pump, selected_steps: "23", confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(current.inventory.value).toMatchObject({ remaining: before.inventory.value.remaining, reserved: { numerator: "575", denominator: "1" } });
  expect(current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
  expect(current.task.value.budgets).toEqual(before.task.value.budgets);
  expect(intents(env).at(-1).payload.command.operation).toBe(NativeOperation.PumpMove);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected dropwise intake driver failure.", write_outcome: WriteOutcome.Uncertain };
function unknownPump(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}

describe("滴加来源取液连续驱动", () => {
  it.each([false, true])("从Source/Lift连续补取23步并安全抬针，精确保存内容及份量后提交目标准备（分数=%s）", async fraction => {
    const env = await setup(fraction);
    try {
      const before = views(env), step = nominalVolumeNl(1n, before.task.value.snapshot.calibrations.SYRINGE);
      expect(BigInt(step.numerator)).toBe(25n * BigInt(step.denominator));
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.Source, total_steps: "23", transfer_progress: { stage: TransferStage.Lift, selected_steps: "23", confirmed_steps: "0" } });
      const result = await env.driver.execute(env.driverRequest);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      const current = views(env);
      expect(current.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, completed: false,
        portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0, deadline_at: null, pending_unit_id: null,
        transfer_progress: { node_id: env.driverRequest.identity.node_id, stage: TransferStage.Done, selected_steps: "23", confirmed_steps: "23", pending_unit_id: null } } });
      expect(current.task.value.budgets).toEqual(before.task.value.budgets);
      expect(current.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: {
        volume_nl: fraction ? { numerator: "1151", denominator: "2" } : { numerator: "575", denominator: "1" },
        source_id: current.inventory.value.source_id, batch_id: current.inventory.value.batch_id } });
      expect(current.inventory.value).toMatchObject({ remaining: { numerator: (BigInt(before.inventory.value.remaining.numerator) - 575n).toString(), denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(current.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(current.device,
        [{ ...parent(before).dependency_versions.sources[0]!, inventory_version: current.inventory.version }]));
      const sent = intents(env);
      expect(sent.map(record => record.payload.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State,
        NativeOperation.MoveZ, NativeOperation.Valve, NativeOperation.PumpMove, NativeOperation.MoveZ]);
      expect(sent.find(record => record.payload.command.operation === NativeOperation.PumpMove).payload.command.params).toMatchObject({ delta_steps: 23 });
      expect(new Set(sent.map(record => record.payload.operation_id)).size).toBe(sent.length);
      expect(sent.every(record => record.correlation.request_id === env.driverRequest.correlation.request_id)).toBe(true);
      const anchor = records(env).filter(record => record.event_type === JournalEventType.EffectCommitted
        && record.payload.operation === SimulationEffectOperation.Position && record.payload.phase === EffectCommitPhase.Settle).at(-1);
      expect(result.position_anchor).toEqual({ position_operation_id: anchor.correlation.operation_id, position_commit_id: anchor.payload.commit_id });
      expect(env.driver.status()).toMatchObject({ active: false, blocked: false, stage: TransferStage.Done }); replay(env);
      const target = prepareDropwiseTargetCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent(current).node_id,
        transfer_node_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(target)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "2" }], progress: { stage: DropwiseStage.Target,
        portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", deadline_at: null,
        transfer_progress: { stage: TransferStage.Lift, selected_steps: "2", confirmed_steps: "0" } } });
      expect(views(env).inventory).toEqual(current.inventory); expect(env.current().device).toEqual(current.device); replay(env);
    } finally { await env.close(); }
  }, 60000);
  it("真实首份排空交接下一份，期限前连续补取和目标准备保留原deadline及两层已送量", async () => {
    const base = await dropwiseNextPortionRuntime(true), heartbeat = keepAlive(base);
    try {
      const interval = base.current(), deadline_at = parent(interval).deadline_at!;
      expect(parent(interval)).toMatchObject({ stage: DropwiseStage.Interval, portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2" });
      expect(interval.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(deadline_at).not.toBeNull();
      expect((await base.writer.commit(nextPortionCandidate(base.current()))).status).toBe(WriteStatus.Durable);
      expect(parent(base.current())).toMatchObject({ stage: DropwiseStage.Source, portion_index: 1, portion_steps: "2", portion_delivered_steps: "0",
        delivered_steps: "2", batch_index: 1, deadline_at, transfer_progress: null });
      const source = prepareDropwiseIntakeCommit({ ...base.current(), inventories: base.inventories() }, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: parent(base.current()).node_id, transfer_node_id: randomUUID(), correlation: {} });
      expect((await base.writer.commit(source)).status).toBe(WriteStatus.Durable);
      base.setNow(Date.parse(deadline_at) - 1);
      const env = prepareDriver(base), before = views(env);
      expect(env.current().now_ms).toBeLessThan(Date.parse(deadline_at));
      expect(parent(before)).toMatchObject({ stage: DropwiseStage.Source, deadline_at, transfer_progress: { stage: TransferStage.Lift, selected_steps: "21" } });
      const result = await env.driver.execute(env.driverRequest);
      expect(result).toMatchObject({ status: Status.Succeeded, task: env.current().task });
      expect(env.current().task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, completed: false, portion_index: 1,
        portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "2", batch_index: 1, deadline_at,
        transfer_progress: { stage: TransferStage.Done, selected_steps: "21", confirmed_steps: "21" } } });
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.current().device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(env.current().device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "525", denominator: "1" });
      expect(env.current().now_ms).toBeLessThan(Date.parse(deadline_at));
      const target = prepareDropwiseTargetCommit(env.current(), { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent(env.current()).node_id,
        transfer_node_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(target)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value).toMatchObject({ budgets: [{ used_steps: "2", reserved_steps: "2" }], progress: { stage: DropwiseStage.Target,
        portion_index: 1, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "2", deadline_at,
        transfer_progress: { stage: TransferStage.Lift, selected_steps: "2" } } });
      const carried = records(env).filter(record => record.payload.changes?.[0]?.replacement?.value?.progress?.portion_index === 1);
      expect(carried.length).toBeGreaterThan(8);
      for (const record of carried) {
        const value = record.payload.changes[0].replacement.value;
        expect(value.progress.deadline_at).toBe(deadline_at);
        if (value.inflight_unit) expect(value.inflight_unit.next_progress.deadline_at).toBe(deadline_at);
      }
      replay(env);
    } finally { await heartbeat.close(); }
  }, 60000);
  it("初始旧版本、错误身份和预算在发送前拒绝，普通拒绝后实例仍可重试", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const request of [{ ...env.driverRequest, expected_task_version: 1 },
        { ...env.driverRequest, identity: { ...env.driverRequest.identity, node_id: randomUUID() } }])
        expect(await env.driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const task = structuredClone(env.current().task); Reflect.set(task.value.budgets[0]!, "reserved_steps", "1");
      const driver = new DropwiseIntakeDriver({ ...env.driverOptions, store: { readTask: () => task, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await driver.execute(env.driverRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(driver.status().blocked).toBe(false); expect(env.driver.status().blocked).toBe(false);
      expect(views(env)).toEqual(before); expect(intents(env)).toHaveLength(0); expect(env.files.bytes).toEqual(bytes);
      env.resumeHeartbeat(); expect((await env.driver.execute(env.driverRequest)).status).toBe(Status.Succeeded);
    } finally { await env.close(); }
  }, 60000);
  it("首次同步前保持三实体旧值，忙碌请求与调用方请求和快照修改隔离", async () => {
    const env = await setup(), entered = gate(), released = gate();
    let pending: ReturnType<DropwiseIntakeDriver["execute"]> | null = null;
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
      const sent = intents(env); expect(sent).toHaveLength(7);
      expect(sent.every(record => record.payload.snapshot_refs.layout_hash === hash && record.correlation.request_id === request_id)).toBe(true); replay(env);
    } finally { released.release(); try { await pending; } finally { await env.close(); } }
  }, 60000);
  it("首次推进同步失败保持三实体原值且零业务发送，驱动随后阻塞", async () => {
    const env = await setup();
    try {
      await env.pauseHeartbeat(); const before = views(env); env.files.syncFault = fault;
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPositionExecutionCode.AdvanceNotDurable });
      expect(views(env)).toEqual(before); expect(intents(env)).toHaveLength(0);
      expect(env.driver.status()).toMatchObject({ active: false, blocked: true, code: WaterPositionExecutionCode.AdvanceNotDurable });
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);
  it("吸液预留同步失败保持库存和预算，停止发泵及后续抬针", async () => {
    const env = await setup(true);
    try {
      const before = views(env); env.files.beforeSync = async () => { const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.IntakePump
          && record.payload.phase === EffectCommitPhase.Reserve) env.files.syncFault = fault; };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPumpExecutionCode.ReserveNotDurable });
      const current = views(env);
      expect(current.inventory).toEqual(before.inventory); expect(current.task.value.budgets).toEqual(before.task.value.budgets);
      expect(current.task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate,
        transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: null } } });
      expect(current.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      const sent = intents(env).map(record => record.payload.command.operation);
      expect(sent).toEqual([NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ, NativeOperation.Valve]);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);
  it("吸液结算同步失败保留三实体预留和分数内容候选，停止抬针", async () => {
    const env = await setup(true);
    try {
      const before = views(env); env.files.beforeSync = async () => { const record = records(env).at(-1);
        if (record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.IntakePump
          && record.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: WaterPumpExecutionCode.SettleNotDurable });
      expectReserved(env, before);
      expect(await env.driver.execute(env.driverRequest)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
    } finally { await env.close(); }
  }, 60000);
  it("UNKNOWN吸液保留三实体预留、库存占用和未知针筒，停止抬针且完整重放", async () => {
    const env = await setup(true);
    try {
      const before = views(env), driver = new DropwiseIntakeDriver({ ...env.driverOptions, device: {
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
});
