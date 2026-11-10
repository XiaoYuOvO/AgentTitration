import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { CleanIntakePumpExecutor } from "../../src/application/tasks/clean-intake-pump-executor.js";
import { CleanPositionExecutor } from "../../src/application/tasks/clean-position-executor.js";
import { CleanPositionQueryExecutor } from "../../src/application/tasks/clean-position-query-executor.js";
import { CleanValveExecutor } from "../../src/application/tasks/clean-valve-executor.js";
import { WaterIntakePumpExecutor } from "../../src/application/tasks/water-intake-pump-executor.js";
import { WaterValveExecutor } from "../../src/application/tasks/water-valve-executor.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/water-position-execution.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/water-pump-execution.js";
import { WaterValveExecutionStatus as ValveStatus } from "../../src/application/tasks/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanIntakeValveContext } from "../fixtures/clean-intake-pump.js";
import { waterIntakeRuntime } from "../fixtures/water-intake-runtime.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(at_pump = true) {
  const original = createCleanIntakeValveContext(), parent = original.task.value.progress, { content_hash: _hash, ...content } = original.task.value.snapshot;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  const configured = { ...content, bindings: { ...content.bindings, syringe_clean: fixtureId(44) },
    actions: { ...content.actions, pre_clean: { ...content.actions.pre_clean, intake_us: 700, valve_settle_ms: 650 } } };
  const seed = { ...original, task: { ...original.task, value: { ...original.task.value,
    progress: { ...parent, clean_progress: { ...parent.clean_progress, stage: CleanStage.Inspect } },
    snapshot: { ...configured, content_hash: createHash("sha256").update(canonicalJson(configured)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 0 }, seed);
  const position = new CleanPositionExecutor(env.options), query = new CleanPositionQueryExecutor(env.options);
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  async function toPump() {
    expect((await position.advance({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} })).status).toBe(PositionStatus.Succeeded);
    for (let index = 0; index < 3; index++) {
      const input = request(); expect((await position.execute(input)).status).toBe(PositionStatus.Succeeded);
      if (index < 2) expect((await query.execute({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(),
        position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id, correlation: {} })).status).toBe(PositionStatus.Succeeded);
    }
    expect((await new CleanValveExecutor(env.options).execute(request())).status).toBe(ValveStatus.Succeeded);
  }
  try { if (at_pump) await toPump(); } catch (error) { await env.port.close(); throw error; }
  return { ...env, request, toPump };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function expectReserved(env: Runtime) {
  const reserve = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record =>
    record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Reserve);
  expect(reserve).toBeDefined(); const current = env.current();
  expect(current.task).toEqual(reserve.payload.changes[0].replacement); expect(current.device).toEqual(reserve.payload.changes[1].replacement);
  expect(env.writer.readInventory(fixtureId(44))).toEqual(reserve.payload.changes[2].replacement);
  expect(current.task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Aspirate, deadline_at: null, pending_unit_id: expect.any(String) } });
  expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(PhysicalKnowledge.Unknown);
  expect(env.writer.readInventory(fixtureId(44))?.value.reserved).toEqual({ numerator: "5000000", denominator: "1" });
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean intake failure.", write_outcome: WriteOutcome.Uncertain };
describe("清洗针筒取液发送执行器", () => {
  it("独立模拟 Pico 串联清洗定位、切阀与取液，保存独立来源及原期限并重放", async () => {
    const env = await setup(), now_ms = env.options.now(), actor = new CleanIntakePumpExecutor({ ...env.options, now: () => now_ms });
    const before = env.current(), submit = vi.spyOn(env.port, "submit"), reads = vi.spyOn(env.writer, "readInventory"), input = env.request();
    try {
      expect((await actor.execute({ ...input, correlation: { communication_generation: fixtureId(3999), pico_request_id: 999 } })).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0]).toMatchObject({ resources: [DeviceResource.Syringe],
        command: { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: 200000 } },
        reservation_commit_ids: [input.reserve_commit_id], correlation: { communication_generation: before.device.value.communication_generation } });
      expect(submit.mock.calls[0]?.[0].correlation.pico_request_id).toBeUndefined(); expect(reads.mock.calls.every(([id]) => id === fixtureId(44))).toBe(true);
      const after = env.current(), stock = env.writer.readInventory(fixtureId(44))!;
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { pending_unit_id: null, total_steps: "100", delivered_steps: "0",
        clean_progress: { stage: CleanStage.Settle, pending_unit_id: null, deadline_at: new Date(now_ms + 500).toISOString() } } });
      expect(after.task.value.progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
        liquid_path_version: after.device.value.liquid_path.version, sources: [{ source_id: fixtureId(44), inventory_id: stock.entity_id, inventory_version: stock.version }] });
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: PhysicalKnowledge.Known, skip_basis: null,
        syringe_contents: { value: { volume_nl: { numerator: "5000000", denominator: "1" }, source_id: fixtureId(44), batch_id: null } } });
      expect(stock.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
      for (const inventory of env.input.inventories) if (inventory.entity_id !== stock.entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      const observed = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record =>
        record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === input.execution_identity.operation_id);
      expect(observed.payload.observation.result).toMatchObject({ operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok,
        effect: Effect.Full, payload: { requested_steps: 200000, sent_steps: 200000, board_delta: 200000 } }); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("错误阶段、旧版本、父节点或缺失清洗库存时拒绝，实例保持可用", async () => {
    const env = await setup(false), actor = new CleanIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(before); await env.toPump(); submit.mockClear();
      const input = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const missing = new CleanIntakePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: () => null, commit: env.writer.commit.bind(env.writer) } });
      expect(await missing.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(actor.status().blocked).toBe(false);
      expect((await actor.execute(input)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("非首循环的上下文错误映射普通拒绝，实例保持可用", async () => {
    const env = await setup(), invalid = structuredClone(env.current().task), progress = invalid.value.progress, submit = vi.spyOn(env.port, "submit"); let changed = true;
    try {
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); Reflect.set(progress.clean_progress, "cycle_index", 1);
      const actor = new CleanIntakePumpExecutor({ ...env.options, store: { readTask: id => changed ? invalid : env.writer.readTask(id),
        readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      changed = false; expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
    } finally { await env.port.close(); }
  }, 30000);
  it("清洗与加水有效取液任务互换执行器时双向拒绝", async () => {
    const clean = await setup();
    try {
      const water = await waterIntakeRuntime(0, true);
      try {
        const request = () => ({ task_id: water.input.task.entity_id, expected_task_version: water.current().task.value.task_version,
          identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
          reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
        expect((await water.position.advance({ ...request(), operation_id: randomUUID(), commit_id: randomUUID() })).status).toBe(PositionStatus.Succeeded);
        expect((await new WaterValveExecutor(water.options).execute(request())).status).toBe(ValveStatus.Succeeded);
        const cleanBytes = Buffer.from(clean.files.bytes), waterBytes = Buffer.from(water.files.bytes), cleanSubmit = vi.spyOn(clean.port, "submit"), waterSubmit = vi.spyOn(water.port, "submit");
        expect(await new CleanIntakePumpExecutor(water.options).execute(request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(await new WaterIntakePumpExecutor(clean.options).execute(clean.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(cleanSubmit).not.toHaveBeenCalled(); expect(waterSubmit).not.toHaveBeenCalled(); expect(clean.files.bytes).toEqual(cleanBytes); expect(water.files.bytes).toEqual(waterBytes);
        expect((await new WaterIntakePumpExecutor(water.options).execute(request())).status).toBe(Status.Succeeded);
        expect((await new CleanIntakePumpExecutor(clean.options).execute(clean.request())).status).toBe(Status.Succeeded); replay(clean);
      } finally { await water.port.close(); }
    } finally { await clean.port.close(); }
  }, 30000);
  it("预留同步前不发送，忙碌门禁及请求副本保持清洗身份", async () => {
    const env = await setup(), actor = new CleanIntakePumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const input = env.request(), original = structuredClone(input), pending = actor.execute(input);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reservation did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(input.identity, "node_id", fixtureId(3999)); Reflect.set(input.execution_identity, "operation_id", fixtureId(3998)); released.release();
      expect((await pending).status).toBe(Status.Succeeded); expect(submit.mock.calls[0]?.[0].operation_id).toBe(original.execution_identity.operation_id); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("登记保存失败仍保留原终态、在途及清洗库存占用", async () => {
    const env = await setup();
    try {
      const actor = new CleanIntakePumpExecutor({ ...env.options, recorder: {
        recordRegistered(...args) { env.files.syncFault = fault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable }); expectReserved(env);
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("预留发布后存储代次变化时不发送，保留清洗三实体预留", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let epoch = 1;
    try {
      const actor = new CleanIntakePumpExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) epoch = 2; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged }); expectReserved(env); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("结算同步失败保留清洗取液预留并阻塞后续发送", async () => {
    const env = await setup();
    try {
      const actor = new CleanIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  }, 30000);
});
