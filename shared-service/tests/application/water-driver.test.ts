import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ActionType } from "../../../contracts/src/plan.js";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { WaterPumpExecutionCode } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { WaterLifecycleOperation } from "../../../contracts/src/water-lifecycle-commit.js";
import { WaterDispenseDriver } from "../../src/application/tasks/transfer/water-dispense-driver.js";
import { WaterDriver } from "../../src/application/tasks/transfer/water-driver.js";
import { WaterExecutionCode as Code, WaterExecutionStatus as Status } from "../../src/application/tasks/transfer/water-execution.js";
import { prepareWaterBatchCommit } from "../../src/application/tasks/transfer/water-lifecycle-draft.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

type Initial = Parameters<typeof waterPositionRuntime>[1];
async function setup(initial: Initial = {}) {
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: initial?.empty_syringe ? 0 : 100, water_entry: true, ...initial });
  const request = { task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) }, correlation: {} };
  const options = { ...env.options, next_id: randomUUID };
  let pendingHeartbeat: Promise<void> | null = null, heartbeatFailure: unknown = null;
  const heartbeat = setInterval(() => {
    if (pendingHeartbeat !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
    pendingHeartbeat = env.command({ operation: NativeOperation.Ping, params: {} }).then(() => {}).catch((error: unknown) => { heartbeatFailure = error; }).finally(() => { pendingHeartbeat = null; });
  }, 500);
  const close = async () => { clearInterval(heartbeat); await pendingHeartbeat; await env.port.close();
    if (heartbeatFailure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw heartbeatFailure; };
  return { ...env, options, request, actor: new WaterDriver(options), close };
}
type Environment = Awaited<ReturnType<typeof setup>>;
function views(env: Environment) { const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function records(env: Environment) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function difference(left: { numerator: string; denominator: string }, right: { numerator: string; denominator: string }) {
  return { numerator: BigInt(left.numerator) * BigInt(right.denominator) - BigInt(right.numerator) * BigInt(left.denominator), denominator: BigInt(left.denominator) * BigInt(right.denominator) };
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };

describe("完整加水动作驱动", { timeout: 60000 }, () => {
  it.each(["进度序号过期", "父节点不符"])("排液返回后拒绝%s的任务", async mismatch => {
    const env = await setup();
    const execute = WaterDispenseDriver.prototype.execute;
    const dispense = vi.spyOn(WaterDispenseDriver.prototype, "execute").mockImplementation(async function (this: WaterDispenseDriver, ...args) {
      const result = await execute.apply(this, args);
      if (!("position_anchor" in result)) return result;
      const { task } = result, { progress } = task.value;
      if (progress?.action !== ActionType.Water || progress.completed) throw new Error("Water progress required.");
      const value = mismatch === "进度序号过期" ? { ...task.value, progress_seq: task.value.progress_seq - 1 }
        : { ...task.value, progress: { ...progress, node_id: randomUUID() } };
      return { ...result, task: { ...task, value } };
    });
    try {
      expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StateChanged });
      expect(records(env).at(-1).payload.operation).not.toBe(WaterLifecycleOperation.Complete);
    } finally { dispense.mockRestore(); await env.close(); }
  });
  it.each([
    { name: "可信余液", initial: {}, intake: 0, total: 100, batches: 1 },
    { name: "完成后保留余液", initial: { total_steps: 60 }, intake: 0, total: 60, batches: 1 },
    { name: "空针筒", initial: { empty_syringe: true }, intake: 1, total: 100, batches: 1 },
    { name: "零位移缺少版本", initial: { empty_syringe: true, z: 0, target_xy: true, missing_versions: true }, intake: 1, total: 100, batches: 1 },
    { name: "容量分批", initial: { empty_syringe: true, capacity_nl: "1000" }, intake: 3, total: 100, batches: 3 },
    { name: "余液用尽后补取", initial: { total_steps: 150 }, intake: 1, total: 150, batches: 2 },
  ])("$name 连续执行并完成父动作，全部实体可重放", async ({ initial, intake, total, batches }) => {
    const env = await setup(initial), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      const result = await env.actor.execute(env.request);
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify({ result, driver: env.actor.status(), current: views(env), records: records(env).slice(-3) }));
      expect(result).toMatchObject({ status: Status.Succeeded });
      const after = views(env), log = records(env); expect(result.task).toEqual(after.task);
      expect(after.task.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: [{ used_steps: String(total), reserved_steps: "0" }],
        progress: { action: ActionType.Water, completed: true, stage: WaterStage.Done, total_steps: String(total), delivered_steps: String(total), batch_index: batches - 1 } });
      expect(after.device.value.resources.Z.position.value).toBe(0); expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: String(initial.empty_syringe ? 0 : Math.max(100 - total, 0) * 25), denominator: "1" });
      const completed = log.at(-1); expect(completed.payload.operation).toBe(WaterLifecycleOperation.Complete);
      expect(completed.event_id).toBe(result.receipt.event_id); expect(completed.payload.action_result.evidence_ids).toEqual([result.receipt.event_id]);
      expect(after.device.value.liquid_path.last_completed_action?.event_id).toBe(result.receipt.event_id);
      const prepared = log.filter(record => record.payload.operation === WaterLifecycleOperation.Prepare);
      expect(prepared.map(record => record.payload.changes[0].replacement.value.progress.batch_index)).toEqual(Array.from({ length: batches }, (_, index) => index));
      const aspirates = log.filter(record => record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Settle);
      expect(aspirates).toHaveLength(intake);
      for (const saved of aspirates) {
        const task = saved.payload.changes[0].replacement, device = saved.payload.changes[1].replacement, progress = task.value.progress;
        const identity = { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: env.request.identity.node_id, transfer_node_id: randomUUID(), correlation: {} };
        const decision = prepareWaterBatchCommit({ task, device, now_ms: Date.now() }, identity);
        expect(decision).toMatchObject({ draft: { changes: [{ replacement: { value: { progress: { batch_index: progress.batch_index, delivered_steps: progress.delivered_steps } } } }] } });
        expect(() => prepareWaterBatchCommit({ task: { ...task, value: { ...task.value, progress: { ...progress, transfer_progress: { ...progress.transfer_progress, confirmed_steps: "0" } } } }, device, now_ms: Date.now() }, identity)).toThrow();
      }
      const oldStock = before.inventories.find(entry => entry?.entity_id === fixtureId(43))!, stock = env.writer.readInventory(fixtureId(43))!;
      if (stock.value.knowledge !== StateCertainty.Known || oldStock.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required.");
      const debit = difference(oldStock.value.remaining, stock.value.remaining), removed = initial.empty_syringe ? total * 25 : Math.max(total - 100, 0) * 25;
      expect(debit.numerator).toBe(BigInt(removed) * debit.denominator); expect(stock.value.reserved).toEqual(oldStock.value.reserved);
      expect(submit.mock.calls.filter(([descriptor]) => descriptor.command.operation === NativeOperation.PumpMove)).toHaveLength(batches + intake);
      const source = new SimulationJournalReplay(2); for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
      expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
      for (const inventory of after.inventories) expect(source.readInventory(inventory!.entity_id)).toEqual(inventory);
    } finally { await env.close(); }
  });
  it("父完成保留后续等待动作，完成事实仍属于原加水动作", async () => {
    const env = await setup({ empty_syringe: true, following_wait: true });
    try {
      expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Succeeded, task: { value: { status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null } } });
      expect(records(env).at(-1).payload.action_result.progress).toMatchObject({ action: ActionType.Water, completed: true, action_index: 0 });
    } finally { await env.close(); }
  });
  it("准备刷盘前不派发，忙碌拒绝且请求副本固定原父身份", async () => {
    const env = await setup({ empty_syringe: true }), entered = gate(), released = gate(), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { entered.release(); await released.promise; }; const pending = env.actor.execute(env.request); await entered.promise;
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(env.request.identity, "node_id", randomUUID()); Reflect.set(env.request.identity, "action_id", randomUUID());
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(env.current().task.value.progress?.node_id).toBe(fixtureId(202));
    } finally { released.release(); await env.close(); }
  });
  it("旧任务版本和错误动作身份在提交前拒绝", async () => {
    const env = await setup(), before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      for (const request of [{ ...env.request, expected_task_version: 0 }, { ...env.request, identity: { ...env.request.identity, action_id: randomUUID() } }])
        expect(await env.actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  });
  it.each([WaterLifecycleOperation.Prepare, WaterLifecycleOperation.PrepareIntake, SimulationEffectOperation.IntakePump, SimulationEffectOperation.Pump, WaterLifecycleOperation.Complete])("%s 同步失败保留已发布状态并阻止后续派发", async operation => {
    const env = await setup({ empty_syringe: operation !== WaterLifecycleOperation.Prepare }), submit = vi.spyOn(env.port, "submit"); let before: ReturnType<typeof views> | null = null;
    try {
      env.files.beforeSync = async () => {
        const saved = records(env).at(-1); if (saved.payload.operation === operation) { before = views(env); env.files.syncFault = fault; }
      };
      expect((await env.actor.execute(env.request)).status).toBe(Status.Blocked); expect(before).not.toBeNull(); expect(views(env)).toEqual(before);
      const sends = submit.mock.calls.length; expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(sends);
      expect(env.current().task.value.status).toBe(TaskStatus.Running);
      if (operation === WaterLifecycleOperation.Prepare || operation === WaterLifecycleOperation.PrepareIntake) expect(submit).not.toHaveBeenCalled();
      if (operation === WaterLifecycleOperation.Complete) expect(env.current().task.value.progress).toMatchObject({ completed: false, stage: WaterStage.Dispense, delivered_steps: "100" });
    } finally { await env.close(); }
  });
  it.each(["epoch", "generation", "receipt", "inventory"])("取液准备期间 %s 变化时阻塞且不派发", async mode => {
    const env = await setup({ empty_syringe: true }), submit = vi.spyOn(env.port, "submit"), snapshot = env.port.snapshot.bind(env.port); let changed = false;
    try {
      vi.spyOn(env.port, "snapshot").mockImplementation(() => ({ ...snapshot(), communication_generation: changed && mode === "generation" ? fixtureId(4999) : snapshot().communication_generation }));
      const store: SimulationBusinessPort = { readTask: id => env.writer.readTask(id), readDevice: id => env.writer.readDevice(id),
        readInventory(id) { const inventory = env.writer.readInventory(id); return inventory && changed && mode === "inventory"
          ? { ...inventory, value: { ...inventory.value, reserved: { numerator: "1", denominator: "1" } } } : inventory; },
        async commit(draft) { const result = await env.writer.commit(draft); changed = true;
          return result.status === WriteStatus.Durable && mode === "receipt" ? { ...result, receipt: { ...result.receipt, storage_epoch: 2 } } : result; } };
      const actor = new WaterDriver({ ...env.options, store, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: changed && mode === "epoch" ? 2 : 1 }) });
      const code = mode === "inventory" ? Code.StateChanged : mode === "generation" ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged;
      expect(await actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code }); expect(submit).not.toHaveBeenCalled();
      expect(env.current().task.value.progress).toMatchObject({ stage: WaterStage.Source, delivered_steps: "0" });
    } finally { await env.close(); }
  });
  it("第二批取液结算失败保留首批用量、已扣库存及当前预留", async () => {
    const env = await setup({ empty_syringe: true, capacity_nl: "1000" }), submit = vi.spyOn(env.port, "submit"), stock = env.writer.readInventory(fixtureId(43))!;
    let settled = 0, before: ReturnType<typeof views> | null = null;
    try {
      env.files.beforeSync = async () => { const saved = records(env).at(-1);
        if (saved.payload.operation === SimulationEffectOperation.IntakePump && saved.payload.phase === EffectCommitPhase.Settle && ++settled === 2) { before = views(env); env.files.syncFault = fault; } };
      expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: WaterPumpExecutionCode.SettleNotDurable }); expect(views(env)).toEqual(before);
      expect(env.current().task.value).toMatchObject({ budgets: [{ used_steps: "40", reserved_steps: "0" }], progress: { delivered_steps: "40", batch_index: 1 } });
      const inventory = env.writer.readInventory(fixtureId(43))!; if (inventory.value.knowledge !== StateCertainty.Known || stock.value.knowledge !== StateCertainty.Known) throw new Error("Known inventory required.");
      expect(inventory.value.reserved).toEqual({ numerator: "1000", denominator: "1" });
      const debit = difference(stock.value.remaining, inventory.value.remaining); expect(debit.numerator).toBe(1000n * debit.denominator);
      const sends = submit.mock.calls.length; expect(await env.actor.execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked }); expect(submit).toHaveBeenCalledTimes(sends);
    } finally { await env.close(); }
  });
  it("准备发布后设备版本变化时阻塞派发", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let changed = false;
    try {
      const store: SimulationBusinessPort = { readTask: id => env.writer.readTask(id), readInventory: id => env.writer.readInventory(id),
        readDevice(id) { const device = env.writer.readDevice(id); return device && changed ? { ...device, version: device.version + 1 } : device; },
        async commit(draft) { const result = await env.writer.commit(draft); changed = true; return result; } };
      expect(await new WaterDriver({ ...env.options, store }).execute(env.request)).toMatchObject({ status: Status.Blocked, code: Code.StateChanged }); expect(submit).not.toHaveBeenCalled();
    } finally { await env.close(); }
  });
});
