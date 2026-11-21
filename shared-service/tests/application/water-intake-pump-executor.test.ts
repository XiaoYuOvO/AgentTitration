import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, SavedObservationStatus, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { WaterIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../src/ports/device.js";
import type { DevicePort } from "../../src/ports/device.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterIntakeRuntime } from "../fixtures/water-intake-runtime.js";

function request(env: Awaited<ReturnType<typeof waterIntakeRuntime>>) {
  return { task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
}
async function setup(z = 0, worker = true) {
  const env = await waterIntakeRuntime(z, worker);
  try {
    const lift = request(env), result = z === 0 ? await env.position.advance({ ...lift, operation_id: lift.execution_identity.operation_id, commit_id: lift.reserve_commit_id }) : await env.position.execute(lift);
    expect(result.status).toBe(WaterPositionExecutionStatus.Succeeded);
    expect((await new WaterValveExecutor(env.options).execute(request(env))).status).toBe(WaterValveExecutionStatus.Succeeded);
    return { ...env, actor: new WaterIntakePumpExecutor(env.options) };
  } catch (error) { await env.port.close(); throw error; }
}
type Environment = Awaited<ReturnType<typeof setup>>;
function views(env: Environment) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }; }
function expectReserved(env: Environment) {
  const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const reserve = records.find(record => record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Reserve);
  expect(reserve).toBeDefined(); const current = views(env);
  expect(current.task).toEqual(reserve.payload.changes[0].replacement); expect(current.device).toEqual(reserve.payload.changes[1].replacement);
  expect(env.writer.readInventory(reserve.payload.changes[2].entity_id)).toEqual(reserve.payload.changes[2].replacement);
  expect(current.task.value.inflight_unit).not.toBeNull(); expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  return reserve;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };

describe("针筒取液执行器", () => {
  it.each([0, 100])("独立模拟 Pico 从 Z=%s 连续取液，成功后精确扣库存并完整重放", async z => {
    const env = await setup(z, true), before = views(env), submit = vi.spyOn(env.port, "submit"), input = request(env), inventoryRead = vi.spyOn(env.writer, "readInventory");
    try {
      expect(await env.actor.execute({ ...input, correlation: { communication_generation: fixtureId(4999), pico_request_id: 999 } })).toMatchObject({ status: Status.Succeeded });
      expect(submit.mock.calls[0]?.[0].correlation).toMatchObject({ communication_generation: before.device.value.communication_generation });
      expect(submit.mock.calls[0]?.[0].correlation.pico_request_id).toBeUndefined(); expect(inventoryRead.mock.calls.every(([id]) => id === fixtureId(43))).toBe(true); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 100 } });
      const after = views(env); expect(after.task.value.progress).toMatchObject({ stage: WaterStage.Aspirate, delivered_steps: "0", completed: false,
        transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" }, pending_unit_id: null });
      expect(after.task.value.inflight_unit).toBeNull(); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "2500", denominator: "1" });
      const stock = env.writer.readInventory(fixtureId(43))!, old = before.inventories.find(entry => entry.entity_id === fixtureId(43))!;
      expect(stock.value.reserved).toEqual(old.value.reserved);
      expect(BigInt(old.value.remaining!.numerator) * BigInt(stock.value.remaining!.denominator) - BigInt(stock.value.remaining!.numerator) * BigInt(old.value.remaining!.denominator))
        .toBe(2500n * BigInt(old.value.remaining!.denominator) * BigInt(stock.value.remaining!.denominator));
      const source = new SimulationJournalReplay(2);
      for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
      expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
      for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    } finally { await env.port.close(); }
  }, 30000);
  it("预留刷盘前不派发，忙碌拒绝且入口保存请求副本", async () => {
    const env = await setup(), entered = gate(), released = gate(), before = views(env), submit = vi.spyOn(env.port, "submit"), input = request(env), original = structuredClone(input);
    try {
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.actor.execute(input); await entered.promise;
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before);
      expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(input.execution_identity, "operation_id", randomUUID()); Reflect.set(input.identity, "node_id", randomUUID());
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit.mock.calls[0]?.[0].operation_id).toBe(original.execution_identity.operation_id);
      expect(env.actor.status()).toMatchObject({ active: false, blocked: false });
    } finally { released.release(); await env.port.close(); }
  });
  it("旧版本、旧子节点、无效提交身份或缺失库存时拒绝，保持原状态", async () => {
    const env = await setup(), before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const input = request(env);
      for (const invalid of [{ ...input, expected_task_version: input.expected_task_version - 1 }, { ...input, identity: { ...input.identity, node_id: randomUUID() } }, { ...input, settle_commit_id: "invalid" }])
        expect((await env.actor.execute(invalid)).status).toBe(Status.Rejected);
      const store: SimulationBusinessPort = { readTask: id => env.writer.readTask(id), readDevice: id => env.writer.readDevice(id), readInventory: () => null, commit: draft => env.writer.commit(draft) };
      expect((await new WaterIntakePumpExecutor({ ...env.options, store }).execute(input)).status).toBe(Status.Rejected);
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it("预留同步失败不派发且后续执行保持阻塞", async () => {
    const env = await setup(), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.syncFault = fault; expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("预留刷盘后存储代次变化时保留三实体预留且不派发", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let epoch = 1;
    try {
      const actor = new WaterIntakePumpExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
      env.files.beforeSync = async () => { epoch = 2; };
      expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged }); expectReserved(env); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it("预留刷盘后同代次撤销普通授权时保留预留且不派发", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let restricted = false;
    try {
      const actor = new WaterIntakePumpExecutor({ ...env.options, authorization: () => ({ mode: restricted ? SendAuthorizationMode.RestrictedStop : SendAuthorizationMode.Normal, storage_epoch: 1 }) });
      env.files.beforeSync = async () => { restricted = true; };
      expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged }); expectReserved(env); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it.each([Code.RegistrationNotDurable, Code.ObservationNotDurable])("%s 回执存储代次失配时保留预留", async code => {
    const env = await setup();
    try {
      const actor = new WaterIntakePumpExecutor({ ...env.options, recorder: {
        async recordRegistered(...args) { const result = await env.policy.recordRegistered(...args); return result.status === WriteStatus.Durable && code === Code.RegistrationNotDurable
          ? { ...result, receipt: { ...result.receipt, storage_epoch: 2 } } : result; },
        async recordObservation(...args) { const result = await env.policy.recordObservation(...args); return result.status === SavedObservationStatus.Saved && code === Code.ObservationNotDurable
          ? { ...result, receipt: { ...result.receipt, storage_epoch: 2 } } : result; },
      } });
      expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code }); expectReserved(env);
    } finally { await env.port.close(); }
  });
  it.each(["task", "device", "inventory"])("预留刷盘后 %s 同版本内容变化时不派发", async entity => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let changed = false;
    try {
      const store: SimulationBusinessPort = {
        readTask(id) { const value = env.writer.readTask(id); return value && changed && entity === "task" ? { ...value, value: { ...value.value, updated_at: "2000-01-01T00:00:00.000Z" } } : value; },
        readDevice(id) { const value = env.writer.readDevice(id); return value && changed && entity === "device" ? { ...value, value: { ...value.value, protocol_state_version: 999 } } : value; },
        readInventory(id) { const value = env.writer.readInventory(id); return value && changed && entity === "inventory" ? { ...value, value: { ...value.value, reserved: { numerator: "1", denominator: "1" } } } : value; },
        commit: draft => env.writer.commit(draft),
      };
      const actor = new WaterIntakePumpExecutor({ ...env.options, store }); env.files.beforeSync = async () => { changed = true; };
      expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated }); expectReserved(env); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it("预留刷盘后通信代次变化时不派发", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"), snapshot = env.port.snapshot.bind(env.port); let changed = false;
    try {
      vi.spyOn(env.port, "snapshot").mockImplementation(() => ({ ...snapshot(), communication_generation: changed ? fixtureId(4999) : snapshot().communication_generation }));
      env.files.beforeSync = async () => { changed = true; };
      expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated }); expectReserved(env); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it.each([JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation, JournalEventType.EffectCommitted])("%s 同步失败保留在途、未知内容及库存占用", async event => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"), observation = vi.spyOn(env.policy, "recordObservation"), input = request(env);
    try {
      env.files.beforeSync = async () => {
        const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (record.event_type === event && (event !== JournalEventType.EffectCommitted || record.payload.phase === EffectCommitPhase.Settle)) env.files.syncFault = fault;
      };
      const code = event === JournalEventType.ProtocolRegistered ? Code.RegistrationNotDurable : event === JournalEventType.DeviceObservation ? Code.ObservationNotDurable : Code.SettleNotDurable;
      expect(await env.actor.execute(input)).toMatchObject({ status: Status.Blocked, code }); expectReserved(env); expect(submit).toHaveBeenCalledTimes(1);
      expect(observation).toHaveBeenCalledTimes(1); expect(observation.mock.calls[0]?.[0]).toMatchObject({ operation_id: input.execution_identity.operation_id,
        observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok } } });
      if (event !== JournalEventType.EffectCommitted) expect(env.policy.unpersistedEvidence()).toEqual(expect.arrayContaining([expect.objectContaining({ event_type: JournalEventType.DeviceObservation })]));
      expect(await env.actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  });
  it("保存原终态后通信代次变化时保留三实体预留", async () => {
    const env = await setup(), snapshot = env.port.snapshot.bind(env.port); let changed = false;
    try {
      vi.spyOn(env.port, "snapshot").mockImplementation(() => ({ ...snapshot(), communication_generation: changed ? fixtureId(4999) : snapshot().communication_generation }));
      const actor = new WaterIntakePumpExecutor({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy),
        async recordObservation(...args) { const result = await env.policy.recordObservation(...args); changed = true; return result; } } });
      expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.CommunicationGenerationChanged }); expectReserved(env);
    } finally { await env.port.close(); }
  });
  it("UNKNOWN 保留在途和库存预留，结束后解除订阅", async () => {
    const env = await setup(), originalSubmit = env.port.submit.bind(env.port), originalObserve = env.port.observe.bind(env.port); let listeners = 0;
    const unknown = (result: NativeResult): NativeResult => result.operation === NativeOperation.PumpMove && result.result_code !== TerminalCode.Rejected
      ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } : result;
    try {
      const port: DevicePort = { submit(description) {
        const ticket = originalSubmit(description); return { ...ticket, terminal: ticket.terminal.then(terminal => terminal.status === DeviceTicketStatus.Terminal ? { ...terminal, result: unknown(terminal.result) } : terminal) };
      }, observe(listener) { listeners++; const off = originalObserve(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
        ? { ...evidence, observation: { kind: ObservationKind.Terminal, result: unknown(evidence.observation.result) } } : evidence)); return () => { listeners--; off(); }; },
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port) };
      const actor = new WaterIntakePumpExecutor({ ...env.options, device: port }); expect((await actor.execute(request(env))).status).toBe(Status.Blocked);
      expectReserved(env); expect(listeners).toBe(0); expect(await actor.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
});
