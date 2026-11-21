import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ShakeDriver } from "../../src/application/tasks/actions/shake-driver.js";
import { ShakeDriverCode as Code, ShakeDriverStatus as Status } from "../../src/application/tasks/actions/shake-driver-execution.js";
import type { ShakeDriverRequest } from "../../src/application/tasks/actions/shake-driver-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { SynchronizationStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { finishShakeMotion, shakeRuntime, shakeSegment } from "../fixtures/shake-runtime.js";

type Runtime = Awaited<ReturnType<typeof shakeRuntime>>;
function request(env: Runtime): ShakeDriverRequest {
  const task = env.writer.readTask(env.input.task.entity_id)!, progress = task.value.progress;
  if (progress?.action !== ActionType.Shake) throw new Error("Shake required.");
  return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.node_id }, correlation: {} };
}
function views(env: Runtime) {
  return { task: env.writer.readTask(env.input.task.entity_id), device: env.writer.readDevice(env.input.device.entity_id),
    inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) };
}
function replay(env: Runtime) {
  const reader = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), shakeSegment);
  expect(reader.readTask(env.input.task.entity_id)).toEqual(views(env).task); expect(reader.readDevice(env.input.device.entity_id)).toEqual(views(env).device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("振荡循环与原期限续跑", () => {
  it.each([false, true])("独立续跑%s完成两次往返，提前调用零写入且完整重放", async independent => {
    const env = await shakeRuntime(), options = { ...env.options, next_id: randomUUID }, original = new ShakeDriver(options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), waiting = await original.execute(request(env));
      if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting));
      expect(waiting.remaining_ms).toBe(25); expect(original.status()).toMatchObject({ active: false, blocked: false, stage: ShakeStage.Dwell, deadline_at: waiting.deadline_at });
      const held = views(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
      expect(await original.execute(request(env))).toMatchObject({ status: Status.Waiting, deadline_at: waiting.deadline_at, remaining_ms: 25 });
      env.setClock(Date.parse(waiting.deadline_at) - 1);
      expect(await original.execute(request(env))).toMatchObject({ status: Status.Waiting, deadline_at: waiting.deadline_at, remaining_ms: 1 });
      expect(views(env)).toEqual(held); expect(env.files.bytes).toEqual(bytes); expect(submit).toHaveBeenCalledTimes(calls);
      env.setClock(Date.parse(waiting.deadline_at)); const driver = independent ? new ShakeDriver(options) : original;
      let result = await driver.execute(request(env));
      while (result.status === Status.Waiting) { env.setClock(Date.parse(result.deadline_at)); result = await driver.execute(request(env)); }
      expect(result.status).toBe(Status.Succeeded); expect(driver.status()).toMatchObject({ active: false, blocked: false, stage: ShakeStage.Done, deadline_at: null });
      const final = views(env);
      expect(final.task?.value).toMatchObject({ status: "succeeded", inflight_unit: null, progress: { completed: true, stage: ShakeStage.Done, cycle_index: 2, cycle_count: 2, origin_steps: 200 } });
      expect(final.device?.value.resources.RACK).toMatchObject({ resource_version: 10, position: { value: 200 }, board_position: { value: 0 }, stopped: { value: true } });
      expect(final.device?.value.platform_version).toBe(before.device?.value.platform_version); expect(final.device?.value.liquid_path).toEqual(before.device?.value.liquid_path);
      expect(final.inventories).toEqual(before.inventories);
      const motions = submit.mock.calls.map(([descriptor]) => descriptor.command);
      expect(motions.map(command => command.operation)).toEqual(Array(4).fill(NativeOperation.RackMove));
      expect(motions.map(command => command.operation === NativeOperation.RackMove ? command.params.delta_steps : null)).toEqual([100, -100, 100, -100]);
      replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it.each([false, true])("零停留一次调用完成全部往返，后续等待%s时交接或结束任务", async next_wait => {
    const env = await shakeRuntime(60000, 0, next_wait), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), submit = vi.spyOn(env.port, "submit");
    try {
      const initial = request(env), result = await driver.execute(initial);
      expect(result.status).toBe(Status.Succeeded); if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      expect(result.task.value).toMatchObject(next_wait ? { status: "running", action_index: 1, progress: null, finished_at: null }
        : { status: "succeeded", action_index: 0, progress: { completed: true, cycle_index: 2 } });
      const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
      expect(record.event_type).toBe(JournalEventType.ShakeLifecycleCommitted); expect(result.receipt.event_id).toBe(record.payload.completion_event_id);
      expect(views(env).task).toEqual(result.task); expect(submit).toHaveBeenCalledTimes(4); replay(env);
      const bytes = Buffer.from(env.files.bytes);
      expect(await driver.execute(initial)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 30000);
  it("从已持久化Done创建新实例只提交父完成，不重发运动", async () => {
    const env = await shakeRuntime(60000, 0);
    try {
      await finishShakeMotion(env); const before = views(env), submit = vi.spyOn(env.port, "submit"), bytes = env.files.bytes.length;
      const result = await new ShakeDriver({ ...env.options, next_id: randomUUID }).execute(request(env));
      expect(result.status).toBe(Status.Succeeded); expect(views(env).task?.value.status).toBe("succeeded");
      expect(views(env).task?.version).toBe(before.task!.version + 1); expect(env.files.bytes.length).toBeGreaterThan(bytes);
      expect(views(env).device).toEqual(before.device); expect(views(env).inventories).toEqual(before.inventories); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it.each([false, true])("父完成同步失败%s时保留Done，成功才返回回执并发布", async fail => {
    const env = await shakeRuntime(60000, 0), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), entered = gate(), released = gate();
    const original = env.writer.commit.bind(env.writer), submit = vi.spyOn(env.port, "submit"); let before: ReturnType<typeof views> | undefined;
    vi.spyOn(env.writer, "commit").mockImplementation(async draft => {
      if (draft.event_type === JournalEventType.ShakeLifecycleCommitted) {
        before = views(env); env.files.throwSync = fail; env.files.beforeSync = async () => { entered.release(); await released.promise; };
      }
      return original(draft);
    });
    try {
      const initial = request(env), pending = driver.execute(initial); await entered.promise;
      expect(before?.task?.value).toMatchObject({ status: "running", progress: { stage: ShakeStage.Done, completed: true } });
      expect(views(env)).toEqual(before); expect(submit).toHaveBeenCalledTimes(4);
      expect(await driver.execute(initial)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy }); released.release();
      const result = await pending;
      if (fail) {
        expect(result).toMatchObject({ status: Status.Blocked, code: Code.CompletionNotDurable }); expect(views(env)).toEqual(before);
        expect(await driver.execute(initial)).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      } else {
        expect(result.status).toBe(Status.Succeeded); expect(views(env).task?.value.status).toBe("succeeded");
        expect(views(env).device).toEqual(before?.device); replay(env);
      }
      expect(submit).toHaveBeenCalledTimes(4);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("旧版本及旧节点拒绝，预留刷盘期间拒绝并发并隔离原请求", async () => {
    const env = await shakeRuntime(), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      const valid = request(env);
      for (const invalid of [{ ...valid, expected_task_version: 1 }, { ...valid, identity: { ...valid.identity, node_id: fixtureId(13999) } }]) {
        expect(await driver.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      }
      expect(submit).not.toHaveBeenCalled();
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = driver.execute(valid); await entered.promise;
      expect(submit).not.toHaveBeenCalled(); expect(await driver.execute(valid)).toMatchObject({ status: Status.Rejected, code: Code.DriverBusy });
      Reflect.set(valid.identity, "node_id", fixtureId(13999)); released.release();
      expect((await pending).status).toBe(Status.Waiting); expect(submit).toHaveBeenCalledTimes(1);
      expect(env.writer.readTask(env.input.task.entity_id)?.value.progress?.node_id).toBe(fixtureId(202));
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it.each([false, true])("原始UNKNOWN %s或首个预留失败后阻断后续派发", async unknown => {
    const env = await shakeRuntime(unknown ? 1 : 60000), driver = new ShakeDriver({ ...env.options, next_id: randomUUID }), submit = vi.spyOn(env.port, "submit");
    try {
      if (!unknown) env.files.throwSync = true;
      expect((await driver.execute(request(env))).status).toBe(Status.Blocked);
      expect(submit).toHaveBeenCalledTimes(unknown ? 1 : 0);
      if (unknown) { expect(env.writer.readTask(env.input.task.entity_id)?.value.inflight_unit).not.toBeNull(); replay(env); }
      expect(await driver.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(submit).toHaveBeenCalledTimes(unknown ? 1 : 0);
    } finally { await env.port.close(); }
  }, 30000);
  it.each([false, true])("等待后通信代次变化%s或存储代次变化阻塞且不再运动", async communication => {
    const env = await shakeRuntime(); let epoch = 1;
    const driver = new ShakeDriver({ ...env.options, next_id: randomUUID, authorization: () => ({ ...env.options.authorization(), storage_epoch: epoch }) });
    const submit = vi.spyOn(env.port, "submit");
    try {
      const waiting = await driver.execute(request(env)); if (waiting.status !== Status.Waiting) throw new Error(JSON.stringify(waiting));
      const held = views(env), motionCount = submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.RackMove).length;
      if (communication) expect((await env.port.synchronize()).status).toBe(SynchronizationStatus.Synchronized); else epoch = 2;
      env.setClock(Date.parse(waiting.deadline_at));
      expect(await driver.execute(request(env))).toMatchObject({ status: Status.Blocked, code: communication ? Code.CommunicationGenerationChanged : Code.StorageEpochChanged });
      expect(views(env)).toEqual(held);
      expect(submit.mock.calls.filter(([value]) => value.command.operation === NativeOperation.RackMove)).toHaveLength(motionCount);
    } finally { await env.port.close(); }
  }, 30000);
});
