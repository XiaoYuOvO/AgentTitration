import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/transfer/index.js";
import {
  StandaloneCleanDriver, type StandaloneCleanDriverOptions, type StandaloneCleanDriverRequest,
  completeStandaloneCleanTaskCommit,
} from "../../src/application/tasks/cleaning/standalone/index.js";
import { CleanDriverStatus as Status, CleanDriverCode as Code } from "../../src/application/tasks/cleaning/shared/index.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { standaloneCleanPumpSeed } from "../fixtures/standalone-clean-intake-pump.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(independent = true, following = false, route?: StandaloneCleanRoute) {
  const seed = standaloneCleanPumpSeed(), { content_hash: _hash, ...snapshot } = seed.task.value.snapshot;
  const content = { ...snapshot, bindings: { ...snapshot.bindings, water_pump: independent ? fixtureId(44) : snapshot.bindings.syringe_clean },
    actions: { ...snapshot.actions, ...(route ? { standalone_clean_route: route } : {}), standalone_clean: { ...snapshot.actions.standalone_clean,
      syringe_dispense: { delta_steps: -40000, speed_raw: 1431 }, water_dispense: { delta_steps: 9000, speed_raw: 1543 } } } };
  const input = { ...seed, task: { ...seed.task, value: { ...seed.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 0, water_position: 0, following_wait: following }, input); let clock = env.options.now();
  const options: StandaloneCleanDriverOptions = { ...env.options, now: () => clock, next_id: randomUUID }, driver = new StandaloneCleanDriver(options);
  function driverRequest(): StandaloneCleanDriverRequest {
    const task = env.current().task, progress = task.value.progress; if (progress?.action !== ActionType.Clean || progress.completed) throw new Error("Clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.node_id }, correlation: {} };
  }
  return { ...env, options, driver, driverRequest, setTime: (value: number) => { clock = value; } };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
}
async function execute(env: Runtime, driver = env.driver) { await env.command({ operation: NativeOperation.Ping, params: {} }); return driver.execute(env.driverRequest()); }
async function finish(env: Runtime, driver = env.driver) {
  let result = await execute(env, driver); while (result.status === Status.Waiting) { env.setTime(Date.parse(result.deadline_at)); result = await execute(env, driver); } return result;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected standalone clean cycle failure.", write_outcome: WriteOutcome.Uncertain };
describe("独立清洗连续驱动", () => {
  it("单泵两轮清洗分别结算一次取液，独立水泵库存保持原值", async () => {
    const env = await setup(true, false, StandaloneCleanRoute.SyringeOnly), submitted = vi.spyOn(env.port, "submit");
    try {
      const { bindings } = env.current().task.value.snapshot, water = env.writer.readInventory(bindings.water_pump);
      expect((await finish(env)).status).toBe(Status.Succeeded);
      expect(env.writer.readInventory(bindings.water_pump)).toEqual(water);
      expect(env.writer.readInventory(bindings.syringe_clean)?.value.remaining).toEqual({ numerator: "98000000", denominator: "1" });
      expect(submitted.mock.calls.filter(([ticket]) => ticket.command.operation === NativeOperation.PumpMove)).toHaveLength(4);
      expect(submitted.mock.calls.some(([ticket]) => ticket.command.operation === NativeOperation.Parallel)).toBe(false);
      replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it.each([false, true])("从 Inspect 完成两次循环与父收尾，独立来源及后续动作 %s", async independent => {
    const env = await setup(independent, independent), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), first = await execute(env); expect(first.status).toBe(Status.Waiting); if (first.status !== Status.Waiting) throw new Error(JSON.stringify(first));
      const held = views(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
      expect(first.remaining_ms).toBe(73); expect(env.driver.status()).toMatchObject({ blocked: false, active: false, stage: CleanStage.Settle, deadline_at: first.deadline_at });
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, deadline_at: first.deadline_at, remaining_ms: 73 });
      env.setTime(Date.parse(first.deadline_at) - 1); expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Waiting, remaining_ms: 1 });
      expect(views(env)).toEqual(held); expect(env.files.bytes).toEqual(bytes); expect(submit).toHaveBeenCalledTimes(calls);
      env.setTime(Date.parse(first.deadline_at)); const driver = independent ? new StandaloneCleanDriver(env.options) : env.driver;
      const second = await execute(env, driver); expect(second.status).toBe(Status.Waiting); if (second.status !== Status.Waiting) throw new Error(JSON.stringify(second));
      expect(Date.parse(second.deadline_at)).toBe(Date.parse(first.deadline_at) + 73);
      expect(env.current().task.value.progress).toMatchObject({ action: ActionType.Clean, stage: CleanStage.Settle, cycle_index: 1, cycle_count: 2 });
      env.setTime(Date.parse(second.deadline_at)); const result = await execute(env, driver); expect(result.status).toBe(Status.Succeeded);
      const cleaned = views(env); expect(cleaned.task.value.progress).toMatchObject({ action: ActionType.Clean, completed: false, stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 });
      expect(cleaned.task.value.status).toBe(TaskStatus.Running); expect(cleaned.task.value.budgets).toEqual(before.task.value.budgets);
      expect(cleaned.device.value.resources.Z.position.value).toBe(0); expect(cleaned.device.value.resources.SYRINGE.position.value).toBe(0); expect(cleaned.device.value.resources.WATER.position.value).toBe(18000);
      expect(cleaned.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" } } });
      expect(env.writer.readInventory(cleaned.task.value.snapshot.bindings.water_pump)?.value).toMatchObject({ remaining: { numerator: independent ? "99685000" : "97685000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      if (independent) expect(env.writer.readInventory(cleaned.task.value.snapshot.bindings.syringe_clean)?.value.remaining).toEqual({ numerator: "98000000", denominator: "1" });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel)).toHaveLength(2);
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.MoveXy)).toHaveLength(1);
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.MoveZ)).toHaveLength(3);
      replay(env); const cursor = env.driverRequest(), sent = submit.mock.calls.length;
      const draft = completeStandaloneCleanTaskCommit({ ...env.current(), now_ms: env.options.now() }, { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(), correlation: {} });
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable); expect(submit).toHaveBeenCalledTimes(sent);
      expect(env.current().task.value).toMatchObject({ status: independent ? TaskStatus.Running : TaskStatus.Succeeded, action_index: independent ? 1 : 0 });
      if (independent) expect(env.current().task.value.progress).toBeNull();
      expect(await driver.execute(cursor)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(submit).toHaveBeenCalledTimes(sent); replay(env);
    } finally { await env.port.close(); }
  }, 90000);
  it("初始版本和节点失配在发送前拒绝，同一实例可继续", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const request = env.driverRequest(), before = views(env);
      expect(await env.driver.execute({ ...request, expected_task_version: request.expected_task_version + 1 })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.driver.execute({ ...request, identity: { ...request.identity, node_id: randomUUID() } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect((await execute(env)).status).toBe(Status.Waiting);
    } finally { await env.port.close(); }
  }, 60000);
  it("同步前保留原任务，拒绝忙碌调用并复制请求", async () => {
    const env = await setup(), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit"), request = env.driverRequest(), before = views(env);
    env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.driver.execute(request);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(JSON.stringify(result)); })]); expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy }); Reflect.set(request.identity, "node_id", randomUUID());
      env.files.beforeSync = null; released.release(); expect((await pending).status).toBe(Status.Waiting); replay(env);
    } finally { released.release(); await pending; await env.port.close(); }
  }, 60000);
  it.each([false, true])("等待后代次变化阻塞，通信变化 %s", async communication => {
    const env = await setup();
    try {
      const waiting = await execute(env); if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting)); const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      env.setTime(Date.parse(waiting.deadline_at));
      if (communication) { const snapshot = env.port.snapshot(); vi.spyOn(env.port, "snapshot").mockReturnValue({ ...snapshot, communication_generation: randomUUID() }); }
      else { const authorization = env.policy.authorization(); env.policy.authorization = () => ({ ...authorization, storage_epoch: authorization.storage_epoch + 1 }); }
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: communication ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  }, 60000);
  it("等待续用拒绝合法的新固定计划，保持原期限并可用原定义继续", async () => {
    const env = await setup();
    try {
      const waiting = await execute(env); if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting));
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), request = env.driverRequest();
      const changed = { ...before.task, value: { ...before.task.value, action_ids: [...before.task.value.action_ids, randomUUID()],
        plan: { ...before.task.value.plan, move_list: [...before.task.value.plan.move_list, { action: ActionType.Wait as const, seconds: 1 }] } } };
      expect(ValidatedTaskDefinition.create(changed)).toBeDefined();
      const readTask = env.writer.readTask.bind(env.writer), proxy = vi.spyOn(env.writer, "readTask").mockImplementation(id => id === changed.entity_id ? changed : readTask(id));
      expect(await env.driver.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.driver.status()).toMatchObject({ blocked: false, deadline_at: waiting.deadline_at });
      proxy.mockRestore(); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      expect(await env.driver.execute(request)).toMatchObject({ status: Status.Waiting, deadline_at: waiting.deadline_at, remaining_ms: 73 });
    } finally { await env.port.close(); }
  }, 60000);
  it("末次抬针发布 Done 后复核安全高度，失配时阻塞父收尾", async () => {
    const env = await setup(), readDevice = env.writer.readDevice.bind(env.writer); let injected = false;
    const proxy = vi.spyOn(env.writer, "readDevice").mockImplementation(id => {
      const device = readDevice(id), progress = env.writer.readTask(env.input.task.entity_id)?.value.progress;
      if (!device || progress?.action !== ActionType.Clean || progress.stage !== CleanStage.Done) return device;
      const axis = device.value.resources.Z; if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known Z required.");
      injected = true; return { ...device, value: { ...device.value, resources: { ...device.value.resources, Z: { ...axis, position: { ...axis.position, value: 1 } } } } };
    });
    try {
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: Code.InvalidState }); expect(injected).toBe(true);
      proxy.mockRestore(); const after = views(env); expect(after.task.value).toMatchObject({ status: TaskStatus.Running, progress: { completed: false, stage: CleanStage.Done } });
      expect(after.device.value.resources.Z.position.value).toBe(0); expect(records(env).some(record => record.payload.operation === SimulationEffectOperation.CleanComplete)).toBe(false);
      const bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(views(env)).toEqual(after); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { proxy.mockRestore(); await env.port.close(); }
  }, 60000);
  it("非末次循环刷盘失败阻塞后续循环和末次抬针", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let injected = false;
    try {
      env.files.beforeSync = async () => { if (!injected && records(env).at(-1)?.payload.operation === SimulationEffectOperation.CleanCycle) { injected = true; env.files.syncFault = fault; } };
      expect(await finish(env)).toMatchObject({ status: Status.Blocked, code: Code.CycleNotDurable }); expect(injected).toBe(true);
      expect(env.current().task.value.progress).toMatchObject({ completed: false, stage: CleanStage.PostLift, cycle_index: 0 });
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.Parallel)).toHaveLength(1);
      const calls = submit.mock.calls.length; expect(await env.driver.execute(env.driverRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(calls);
    } finally { await env.port.close(); }
  }, 60000);
  it("双泵 UNKNOWN 保留在途并停止循环、抬针和父完成", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      const driver = new StandaloneCleanDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation); } } });
      expect(await finish(env, driver)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { completed: false, stage: CleanStage.ParallelDispense, cycle_index: 0 } });
      expect(env.current().device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.MoveZ)).toHaveLength(2); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
