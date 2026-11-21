import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { createWaterValveContext } from "../fixtures/water-valve.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(at_valve = true) {
  const original = createCleanPositionContext(), { content_hash: _hash, ...content } = original.task.value.snapshot;
  const configured = { ...content, actions: { ...content.actions, pre_clean: { ...content.actions.pre_clean, intake_us: 700, valve_settle_ms: 650 } } };
  const seed = { ...original, task: { ...original.task, value: { ...original.task.value,
    snapshot: { ...configured, content_hash: createHash("sha256").update(canonicalJson(configured)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { prepare_valve: true }, seed);
  const position = new CleanPositionExecutor(env.options), query = new CleanPositionQueryExecutor(env.options);
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  async function toValve() {
    expect((await position.advance({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} })).status).toBe(PositionStatus.Succeeded);
    for (let index = 0; index < 3; index++) {
      const input = request(); expect((await position.execute(input)).status).toBe(PositionStatus.Succeeded);
      if (index < 2) expect((await query.execute({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(),
        position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id, correlation: {} })).status).toBe(PositionStatus.Succeeded);
    }
  }
  try { if (at_valve) await toValve(); } catch (error) { await env.port.close(); throw error; }
  return { ...env, request, toValve };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean valve failure.", write_outcome: WriteOutcome.Uncertain };
describe("前置清洗取液阀发送执行器", () => {
  it("独立模拟 Pico 串联定位下针和取液阀，保存实际输出并完整重放", async () => {
    const env = await setup(), actor = new CleanValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), input = env.request(), fixed = before.task.value.snapshot.actions.pre_clean;
      expect(before.task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve } });
      expect((await actor.execute(input)).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      const after = env.current(); expect(after.task.value.progress).toMatchObject({ pending_unit_id: null,
        clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: null, cycle_index: 0 } });
      expect(after.task.value.inflight_unit).toBeNull(); expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, []));
      expect(after.device.value.liquid_path.valve).toMatchObject({ valve_version: before.device.value.liquid_path.valve.valve_version! + 2,
        output_us: { knowledge: StateCertainty.Known, value: fixed.intake_us } });
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.resources).toEqual(before.device.value.resources);
      expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
      const record = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record =>
        record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === input.execution_identity.operation_id);
      expect(record.payload.observation.result).toMatchObject({ operation: NativeOperation.Valve, result_code: TerminalCode.Ok,
        effect: Effect.Full, basis: EvidenceBasis.Output, payload: { applied_us: 700 } });
      expect(record.payload.observation.result.payload.settle_elapsed_ms).toBeGreaterThanOrEqual(fixed.valve_settle_ms); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("错误阶段、旧版本和父节点在发送前拒绝，实例仍可执行当前清洗阀", async () => {
    const env = await setup(false), actor = new CleanValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = Buffer.from(env.files.bytes);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(before);
      await env.toValve(); submit.mockClear();
      const input = env.request(), readyBytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(readyBytes); expect(actor.status().blocked).toBe(false);
      expect((await actor.execute(input)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("加水和清洗固定入口双向拒绝另一类有效阀任务", async () => {
    const clean = await setup(), seed = createWaterValveContext(), z = seed.device.value.resources.Z.position;
    try {
      if (z.knowledge !== StateCertainty.Known) throw new Error("Known target depth required.");
      const water = await waterPositionRuntime(true, { prepare_valve: true, target_xy: true, z: z.value }, seed);
      try {
        const task = water.current().task, progress = task.value.progress;
        if (progress?.action !== ActionType.Water || !progress.transfer_progress) throw new Error("Water transfer required.");
        const waterRequest = { task_id: task.entity_id, expected_task_version: task.value.task_version,
          identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress.node_id },
          execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
        const cleanRequest = clean.request(), waterSubmit = vi.spyOn(water.port, "submit"), cleanSubmit = vi.spyOn(clean.port, "submit");
        const waterBytes = Buffer.from(water.files.bytes), cleanBytes = Buffer.from(clean.files.bytes);
        const wrongClean = new CleanValveExecutor(water.options), wrongWater = new WaterValveExecutor(clean.options);
        expect(await wrongClean.execute(waterRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(await wrongWater.execute(cleanRequest)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(wrongClean.status().blocked).toBe(false); expect(wrongWater.status().blocked).toBe(false);
        expect(waterSubmit).not.toHaveBeenCalled(); expect(cleanSubmit).not.toHaveBeenCalled();
        expect(water.files.bytes).toEqual(waterBytes); expect(clean.files.bytes).toEqual(cleanBytes);
        expect((await new WaterValveExecutor(water.options).execute(waterRequest)).status).toBe(Status.Succeeded);
        expect((await new CleanValveExecutor(clean.options).execute(cleanRequest)).status).toBe(Status.Succeeded); replay(clean);
      } finally { await water.port.close(); }
    } finally { await clean.port.close(); }
  }, 30000);
  it("非首循环映射普通拒绝，保持实例可用", async () => {
    const env = await setup(), invalid = structuredClone(env.current().task), progress = invalid.value.progress, submit = vi.spyOn(env.port, "submit");
    try {
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
      Reflect.set(progress.clean_progress, "cycle_index", 1);
      const actor = new CleanValveExecutor({ ...env.options, store: { readTask: () => invalid,
        readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 30000);
  it("预留同步前不发送，忙碌检查及请求副本保持清洗身份", async () => {
    const env = await setup(), actor = new CleanValveExecutor(env.options), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      const input = env.request(); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = actor.execute(input);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reservation did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(input.identity, "node_id", fixtureId(2999)); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("登记刷盘失败仍保存原终态，保留预留并阻塞后续发送", async () => {
    const env = await setup();
    try {
      const actor = new CleanValveExecutor({ ...env.options, recorder: {
        recordRegistered(...args) { env.files.syncFault = fault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("预留期间通信代次变化时保留预留且不派发", async () => {
    const env = await setup(), submit = vi.fn(env.port.submit.bind(env.port)); let changed = false;
    try {
      const actor = new CleanValveExecutor({ ...env.options, device: { ...env.port, submit,
        snapshot: () => ({ ...env.port.snapshot(), communication_generation: changed ? fixtureId(2999) : env.port.snapshot().communication_generation }) } });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) changed = true; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated });
      expect(submit).not.toHaveBeenCalled(); expect(env.current().task.value.inflight_unit).not.toBeNull(); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("结算同步失败保留清洗阀预留和未知输出", async () => {
    const env = await setup();
    try {
      const actor = new CleanValveExecutor(env.options);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve, pending_unit_id: expect.any(String) } });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
});
