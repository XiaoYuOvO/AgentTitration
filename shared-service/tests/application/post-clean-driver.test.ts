import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { completeAddTaskCommit } from "../../src/application/tasks/transfer/add-completion.js";
import { PostCleanDriver } from "../../src/application/tasks/cleaning/clean-drivers.js";
import { PostCleanDriverCode as Code, PostCleanDriverStatus as Status } from "../../src/application/tasks/cleaning/post-clean-driver-execution.js";
import type { PostCleanDriverFailure, PostCleanDriverOptions, PostCleanDriverRequest } from "../../src/application/tasks/cleaning/post-clean-driver-execution.js";
import { WaterPositionExecutionCode } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutionCode } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { configuredPostCleanSeed } from "../fixtures/post-clean-intake-pump.js";
import { postCleanPositionRuntime } from "../fixtures/post-clean-position.js";
import { fixtureId } from "../fixtures/action-context.js";

async function setup(independent = false) {
  const seed = configuredPostCleanSeed(fixtureId(independent ? 44 : 43)), parent = seed.task.value.progress;
  if (parent?.action !== ActionType.Add) throw new Error("Add parent required.");
  const device = { ...seed.device, value: { ...seed.device.value, platform_version: null, resources: { ...seed.device.value.resources,
    Z: { ...seed.device.value.resources.Z, resource_version: null } } } };
  const env = await postCleanPositionRuntime({ ...seed, device, task: { ...seed.task, value: { ...seed.task.value,
    progress: { ...parent, dependency_versions: intakeDependencyVersions(device, parent.dependency_versions.sources) } } } }); let clock = env.options.now();
  const options: PostCleanDriverOptions = { ...env.options, next_id: randomUUID, now: () => clock }, driver = new PostCleanDriver(options);
  const request = (): PostCleanDriverRequest => { const task = env.current().task, parent = task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed || parent.clean_progress === null) throw new Error("Post-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.clean_progress.node_id }, correlation: {} }; };
  return { ...env, options, driver, driverRequest: request, setTime: (value: number) => { clock = value; } };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime) { const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); } }
async function execute(env: Runtime, driver = env.driver) { await env.command({ operation: NativeOperation.Ping, params: {} }); return driver.execute(env.driverRequest()); }
async function finish(env: Runtime, driver = env.driver) { let result = await execute(env, driver);
  while (result.status === Status.Waiting) { env.setTime(Date.parse(result.deadline_at)); result = await execute(env, driver); } return result; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected post-clean driver failure.", write_outcome: WriteOutcome.Uncertain };
type Line = { event_type: JournalEventType; payload: { operation?: string; phase?: EffectCommitPhase; changes?: { replacement: { value: { progress: { clean_progress: { stage: CleanStage } } } } }[] } };
const faults: { name: string; matches: (line: Line) => boolean; code: PostCleanDriverFailure; stage: CleanStage; commands: number }[] = [
  { name: "位置查询", matches: line => line.event_type === JournalEventType.TaskPositionRefreshed, code: WaterPositionExecutionCode.RefreshNotDurable, stage: CleanStage.Waste, commands: 1 },
  { name: "取液阀预留", matches: line => line.payload.operation === SimulationEffectOperation.Valve && line.payload.phase === EffectCommitPhase.Reserve, code: WaterValveExecutionCode.ReserveNotDurable, stage: CleanStage.IntakeValve, commands: 4 },
  { name: "取液结算", matches: line => line.payload.operation === SimulationEffectOperation.IntakePump && line.payload.phase === EffectCommitPhase.Settle, code: WaterPumpExecutionCode.SettleNotDurable, stage: CleanStage.Aspirate, commands: 6 },
  { name: "双泵结算", matches: line => line.payload.operation === SimulationEffectOperation.CleanParallelPump && line.payload.phase === EffectCommitPhase.Settle, code: WaterPumpExecutionCode.SettleNotDurable, stage: CleanStage.ParallelDispense, commands: 8 },
  { name: "循环交接", matches: line => line.payload.operation === AddLifecycleOperation.ContinuePostClean, code: Code.CycleNotDurable, stage: CleanStage.PostLift, commands: 8 },
  { name: "末次抬针预留", matches: line => line.payload.operation === SimulationEffectOperation.Position && line.payload.phase === EffectCommitPhase.Reserve
    && line.payload.changes?.[0]?.replacement.value.progress.clean_progress.stage === CleanStage.PostLift, code: WaterPositionExecutionCode.ReserveNotDurable, stage: CleanStage.PostLift, commands: 12 },
];
describe("添加后置清洗连续驱动", () => {
  it.each([false, true])("独立 Worker 串联 2 次清洗、原期限及末次抬针，独立来源 %s", async independent => {
    const env = await setup(independent), submit = vi.spyOn(env.port, "submit"); let driver = env.driver;
    try {
      const before = views(env), clean_id = before.task.value.snapshot.bindings.syringe_clean, water_id = before.task.value.snapshot.bindings.water_pump;
      let result = await execute(env, driver), waits = 0;
      while (result.status === Status.Waiting) {
        waits++; const waiting = views(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length, deadline = result.deadline_at;
        expect(result.remaining_ms).toBe(750); expect(driver.status()).toMatchObject({ active: false, blocked: false, stage: CleanStage.Settle, deadline_at: deadline });
        expect(await driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, deadline_at: deadline, remaining_ms: 750 });
        env.setTime(Date.parse(deadline) - 1); expect(await driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, deadline_at: deadline, remaining_ms: 1 });
        expect(views(env)).toEqual(waiting); expect(env.files.bytes).toEqual(bytes); expect(submit).toHaveBeenCalledTimes(calls);
        if (independent && waits === 1) driver = new PostCleanDriver(env.options);
        env.setTime(Date.parse(deadline)); result = await execute(env, driver);
      }
      expect(result.status).toBe(Status.Succeeded); expect(waits).toBe(2); const after = views(env), operations = submit.mock.calls.map(([value]) => value.command.operation).filter(value => value !== NativeOperation.Ping);
      expect(operations.filter(value => value === NativeOperation.MoveXy)).toHaveLength(1); expect(operations.filter(value => value === NativeOperation.MoveZ)).toHaveLength(2);
      expect(operations.filter(value => value === NativeOperation.Parallel)).toHaveLength(2); expect(operations.filter(value => value === NativeOperation.PumpMove)).toHaveLength(2);
      expect(after.task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, progress: { stage: AddStage.PostClean, completed: false, delivered_steps: "100",
        pending_unit_id: null, clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2, pending_unit_id: null } } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.resources.Z.position.value).toBe(0);
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(14000);
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(env.writer.readInventory(clean_id)?.value).toMatchObject({ remaining: { numerator: independent ? "99500000" : "99255000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      if (independent) expect(env.writer.readInventory(water_id)?.value).toMatchObject({ remaining: { numerator: "99755000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      for (const [command] of submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel)) {
        const facts = records(env).filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === command.operation_id);
        expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
      }
      replay(env); if (result.status !== Status.Succeeded) throw new Error("Post-clean completion required.");
      const parent = after.task.value.progress; if (parent?.action !== ActionType.Add) throw new Error("Add parent required.");
      const completed = completeAddTaskCommit({ ...env.current(), now_ms: env.options.now() }, { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), parent_node_id: parent.node_id, correlation: {} });
      expect((await env.writer.commit(completed)).status).toBe(WriteStatus.Durable); expect(env.current().task.value.status).toBe(TaskStatus.Succeeded);
      expect(env.current().device.value.resources).toEqual(after.device.value.resources); expect(views(env).inventories).toEqual(after.inventories); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("错误身份、任务版本和预算在发送前拒绝", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.driverRequest();
      expect(await env.driver.execute({ ...request, expected_task_version: request.expected_task_version + 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.driver.execute({ ...request, identity: { ...request.identity, node_id: randomUUID() } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const invalid = structuredClone(before.task); Reflect.set(invalid.value.budgets[0]!, "used_steps", "0");
      const actor = new PostCleanDriver({ ...env.options, store: { readTask: () => invalid, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(views(env)).toEqual(before);
      expect(submit).not.toHaveBeenCalled(); expect(env.driver.status().blocked).toBe(false);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保持持久化状态原值，拒绝忙碌调用并隔离请求及快照引用", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), request = env.driverRequest(), original = structuredClone(request);
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.driver.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Driver did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.driver.execute(original)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(request.identity, "node_id", randomUUID()); Reflect.set(env.options.snapshot_refs, "config_hash", "b".repeat(64)); env.files.beforeSync = null; released.release();
      expect((await pending).status).toBe(Status.Waiting); const intents = records(env).filter(record => record.event_type === JournalEventType.SendIntent);
      expect(intents.every(record => record.payload.snapshot_refs.config_hash === before.task.value.snapshot.content_hash)).toBe(true); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it.each(faults)("$name 持久化失败阻断后续发送", async failure => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let injected = false;
    try {
      env.files.beforeSync = async () => { const last = records(env).at(-1); if (!injected && last && failure.matches(last)) { injected = true; env.files.syncFault = fault; } };
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: failure.code }); expect(injected).toBe(true);
      expect(env.driver.status()).toMatchObject({ blocked: true, stage: failure.stage });
      expect(submit.mock.calls.filter(([value]) => value.command.operation !== NativeOperation.Ping)).toHaveLength(failure.commands);
      const calls = submit.mock.calls.length; expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(calls);
      const parent = env.current().task.value.progress; expect(parent).toMatchObject({ completed: false, stage: AddStage.PostClean, delivered_steps: "100" });
    } finally { await env.port.close(); }
  }, 90000);
  it.each([false, true])("跨等待代次变化阻塞，通信变化 %s", async communication => {
    const env = await setup();
    try {
      const result = await execute(env); expect(result.status).toBe(Status.Waiting); if (result.status !== Status.Waiting) throw new Error("Wait required.");
      const before = views(env), submit = vi.spyOn(env.port, "submit"); env.setTime(Date.parse(result.deadline_at));
      if (communication) { const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() }); }
      else { const authorization = env.options.authorization(); env.policy.authorization = () => ({ ...authorization, storage_epoch: authorization.storage_epoch + 1 }); }
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: communication ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 双泵保留预留并阻止循环交接和抬针", async () => {
    const env = await setup(true), submit = vi.spyOn(env.port, "submit");
    try {
      const actor = new PostCleanDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await finish(env, actor)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: AddStage.PostClean, completed: false,
        delivered_steps: "100", clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, pending_unit_id: expect.any(String) } } });
      expect(env.current().device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
      expect(env.writer.readInventory(env.current().task.value.snapshot.bindings.water_pump)?.value).toMatchObject({ remaining: { numerator: "100000000", denominator: "1" }, reserved: { numerator: "122500", denominator: "1" } });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.MoveZ)).toHaveLength(1);
      expect(records(env).some(record => record.payload.operation === AddLifecycleOperation.ContinuePostClean)).toBe(false); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
});
