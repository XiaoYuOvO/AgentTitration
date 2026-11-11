import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { WaterPumpErrorCode } from "../../src/application/actions/water-pump-context.js";
import { AddIntakeDriver } from "../../src/application/tasks/add-intake-driver.js";
import { prepareAddIntakeCommit } from "../../src/application/tasks/add-lifecycle-draft.js";
import { CleanPositionExecutor } from "../../src/application/tasks/clean-position-executor.js";
import { PreCleanDriver } from "../../src/application/tasks/pre-clean-driver.js";
import { PreCleanDriverCode as Code, PreCleanDriverStatus as Status } from "../../src/application/tasks/pre-clean-driver-execution.js";
import type { PreCleanDriverOptions, PreCleanDriverRequest } from "../../src/application/tasks/pre-clean-driver-execution.js";
import { WaterDispenseExecutionStatus } from "../../src/application/tasks/water-dispense-execution.js";
import { WaterPositionExecutionCode, WaterPositionExecutionStatus } from "../../src/application/tasks/water-position-execution.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/water-pump-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { cleanPumpRuntime, replayCleanPump } from "../fixtures/clean-pump-runtime.js";
import { fixtureId } from "../fixtures/action-context.js";

async function setup(independent = false) {
  const env = await cleanPumpRuntime(false, { water_position: 0, clean_source_id: fixtureId(independent ? 44 : 43) }); let clock = env.options.now();
  const options: PreCleanDriverOptions = { ...env.options, now: () => clock, next_id: randomUUID }, driver = new PreCleanDriver(options);
  const request = (): PreCleanDriverRequest => { const task = env.current().task, parent = task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.clean_progress.node_id }, correlation: {} }; };
  return { ...env, options, driver, driverRequest: request, setTime: (value: number) => { clock = value; } };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function views(env: Runtime) { return { ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
async function execute(env: Runtime, driver = env.driver) { await env.command({ operation: NativeOperation.Ping, params: {} }); return driver.execute(env.driverRequest()); }
async function finish(env: Runtime, driver = env.driver) { let result = await execute(env, driver);
  while (result.status === Status.Waiting) { env.setTime(Date.parse(result.deadline_at)); result = await execute(env, driver); } return result; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected pre-clean driver failure.", write_outcome: WriteOutcome.Uncertain };
describe("添加前置清洗连续驱动", () => {
  it.each([false, true])("独立 Worker 完成清洗、父推进及来源取液，独立来源 %s", async independent => {
    const env = await setup(independent), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), waiting = await execute(env); expect(waiting.status).toBe(Status.Waiting); if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting));
      const held = views(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
      expect(waiting.remaining_ms).toBe(500); expect(env.driver.status()).toMatchObject({ blocked: false, active: false, stage: CleanStage.Settle, deadline_at: waiting.deadline_at });
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, deadline_at: waiting.deadline_at, remaining_ms: 500 });
      env.setTime(Date.parse(waiting.deadline_at) - 1); expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, remaining_ms: 1 });
      expect(views(env).task).toEqual(held.task); expect(views(env).device).toEqual(held.device); expect(views(env).inventories).toEqual(held.inventories);
      expect(env.files.bytes).toEqual(bytes); expect(submit).toHaveBeenCalledTimes(calls);
      env.setTime(Date.parse(waiting.deadline_at)); const driver = independent ? new PreCleanDriver(env.options) : env.driver;
      const result = await execute(env, driver); expect(result.status).toBe(Status.Succeeded); const cleaned = views(env), configuration = cleaned.task.value.snapshot.actions.pre_clean;
      expect(cleaned.task.value.progress).toMatchObject({ stage: AddStage.PreClean, completed: false, delivered_steps: "0", clean_progress: { stage: CleanStage.Done, cycle_index: 0, cycle_count: 1 } });
      expect(cleaned.task.value.budgets).toEqual(before.task.value.budgets); expect(cleaned.device.value.resources.Z.position.value).toBe(0);
      expect(cleaned.device.value.resources.SYRINGE.position.value).toBe(0); expect(cleaned.device.value.resources.WATER.position.value).toBe(configuration.water_dispense.delta_steps);
      const clean_id = cleaned.task.value.snapshot.bindings.syringe_clean, water_id = cleaned.task.value.snapshot.bindings.water_pump;
      expect(env.writer.readInventory(clean_id)?.value).toMatchObject({ remaining: { numerator: independent ? "95000000" : "93250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      if (independent) expect(env.writer.readInventory(water_id)?.value).toMatchObject({ remaining: { numerator: "98250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      const parallel = submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel); expect(parallel).toHaveLength(1);
      const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === parallel[0]![0].operation_id);
      expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]); replayCleanPump(env);
      const cursor = env.driverRequest(), handoffCalls = submit.mock.calls.length;
      expect((await new CleanPositionExecutor(env.options).advance({ ...cursor, operation_id: randomUUID(), commit_id: randomUUID() })).status).toBe(WaterPositionExecutionStatus.Succeeded);
      expect(submit).toHaveBeenCalledTimes(handoffCalls); expect(env.current().task.value.progress).toMatchObject({ stage: AddStage.Source, clean_progress: null });
      expect(env.current().device).toEqual(cleaned.device); expect(views(env).inventories).toEqual(cleaned.inventories);
      const input = env.current(), parent = input.task.value.progress, transfer_node_id = randomUUID(); if (!parent) throw new Error("Source required.");
      const draft = prepareAddIntakeCommit({ ...input, now_ms: env.options.now(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) },
        { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id, correlation: {} });
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); await env.command({ operation: NativeOperation.Ping, params: {} });
      expect(await new AddIntakeDriver(env.options).execute({ ...cursor, expected_task_version: env.current().task.value.task_version,
        identity: { ...cursor.identity, node_id: transfer_node_id } })).toMatchObject({ status: WaterDispenseExecutionStatus.Succeeded });
      expect(env.current().task.value.progress).toMatchObject({ stage: AddStage.Aspirate, completed: false, delivered_steps: "0", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } });
      expect(env.current().device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "2500", denominator: "1" });
      expect(env.current().task.value.budgets).toEqual(before.task.value.budgets); replayCleanPump(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("初始任务版本、节点及多循环失配在发送前拒绝", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const request = env.driverRequest(), before = env.current().task;
      expect(await env.driver.execute({ ...request, expected_task_version: request.expected_task_version + 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.driver.execute({ ...request, identity: { ...request.identity, node_id: randomUUID() } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const task = structuredClone(before), parent = task.value.progress; if (parent?.action !== ActionType.Add || !parent.clean_progress) throw new Error("Pre-clean required.");
      const { content_hash: _hash, ...snapshot } = task.value.snapshot, content = { ...snapshot, actions: { ...snapshot.actions, pre_clean: { ...snapshot.actions.pre_clean, cycles: 2 } } };
      Reflect.set(task.value, "snapshot", { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") }); Reflect.set(parent.clean_progress, "cycle_count", 2);
      const driver = new PreCleanDriver({ ...env.options, store: { readTask: () => task, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(submit).not.toHaveBeenCalled(); expect(env.current().task).toEqual(before);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保持原任务，拒绝忙碌调用并隔离请求", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    const request = env.driverRequest(), before = env.current().task; env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.driver.execute(request);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]); expect(env.current().task).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy }); Reflect.set(request.identity, "node_id", randomUUID());
      env.files.beforeSync = null; released.release(); expect((await pending).status).toBe(Status.Waiting); replayCleanPump(env);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it.each([{ operation: SimulationEffectOperation.IntakePump, phase: EffectCommitPhase.Settle, code: WaterPumpExecutionCode.SettleNotDurable, stage: CleanStage.Aspirate },
    { operation: SimulationEffectOperation.CleanParallelPump, phase: EffectCommitPhase.Settle, code: WaterPumpExecutionCode.SettleNotDurable, stage: CleanStage.ParallelDispense },
    { operation: SimulationEffectOperation.Position, phase: EffectCommitPhase.Reserve, code: WaterPositionExecutionCode.ReserveNotDurable, stage: CleanStage.LiftAfter }])("$stage 持久化失败停止后续发送", async failure => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let injected = false;
    try {
      env.files.beforeSync = async () => { const last = records(env).at(-1); if (!injected && last?.payload.operation === failure.operation && last.payload.phase === failure.phase
        && (failure.operation !== SimulationEffectOperation.Position || last.payload.changes[0].replacement.value.progress.clean_progress.stage === failure.stage)) { injected = true; env.files.syncFault = fault; } };
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: failure.code }); expect(injected).toBe(true); expect(env.driver.status()).toMatchObject({ blocked: true, stage: failure.stage });
      const calls = submit.mock.calls.length; expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(calls);
      expect(env.current().task.value.progress).toMatchObject({ completed: false, stage: AddStage.PreClean, delivered_steps: "0" });
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("等待后代次变化阻塞，通信变化 %s", async communication => {
    const env = await setup();
    try {
      const result = await execute(env); if (result.status !== Status.Waiting) throw new Error(JSON.stringify(result)); const before = env.current(), submit = vi.spyOn(env.port, "submit");
      env.setTime(Date.parse(result.deadline_at));
      if (communication) { const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() }); }
      else { const authorization = env.policy.authorization(); env.policy.authorization = () => ({ ...authorization, storage_epoch: authorization.storage_epoch + 1 }); }
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: communication ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 双泵保留预留且不抬针或推进父添加", async () => {
    const env = await setup(true), submit = vi.spyOn(env.port, "submit");
    try {
      const driver = new PreCleanDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await finish(env, driver)).toMatchObject({ status: Status.Blocked, code: WaterPumpErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PreClean, clean_progress: { stage: CleanStage.ParallelDispense } } });
      expect(env.current().device.value.resources.WATER.position.knowledge).toBe(PhysicalKnowledge.Unknown);
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.MoveZ)).toHaveLength(2); replayCleanPump(env);
    } finally { await env.port.close(); }
  }, 60000);
});
