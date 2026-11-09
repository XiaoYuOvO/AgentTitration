import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { prepareWaterIntakeCommit } from "../../src/application/tasks/water-lifecycle-draft.js";
import { prepareWaterPositionAdvance } from "../../src/application/tasks/water-position-advance.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/water-position-execution.js";
import { WaterPositionError, WaterPositionReservation } from "../../src/application/tasks/water-position-transition.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionBinding as binding } from "../fixtures/water-position.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(z = 100, worker = false) {
  const env = await waterPositionRuntime(worker, { z, water_entry: true, empty_syringe: true, syringe_position: 0, missing_versions: z === 0, prepare_valve: true });
  try {
    const candidate = prepareWaterIntakeCommit({ ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) }, {
      commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: fixtureId(202), transfer_node_id: fixtureId(210), correlation: {},
    });
    expect((await env.writer.commit(candidate)).status).toBe(WriteStatus.Durable); return env;
  } catch (error) { await env.port.close(); throw error; }
}
type Environment = Awaited<ReturnType<typeof setup>>;
function views(env: Environment) {
  const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) };
}
function request(env: Environment) {
  const { task } = env.current(); return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: {}, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() };
}
function advanceRequest(env: Environment) {
  const { execution_identity, reserve_commit_id, settle_commit_id: _settle, ...base } = request(env);
  return { ...base, operation_id: execution_identity.operation_id, commit_id: reserve_commit_id };
}
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
function expectCompletedLift(env: Environment, before: ReturnType<typeof views>) {
  const after = views(env), progress = after.task.value.progress;
  expect(progress).toMatchObject({ stage: "source", batch_steps: "100", delivered_steps: "0", pending_unit_id: null,
    transfer_progress: { stage: TransferStage.Valve, direction: TransferDirection.Aspirate, confirmed_steps: "0", pending_unit_id: null } });
  expect(after.task.value.inflight_unit).toBeNull(); expect(after.device.value.resources.Z.position.value).toBe(0);
  expect(progress?.dependency_versions.sources).toEqual(before.task.value.progress?.dependency_versions.sources);
  expect(progress?.dependency_versions.resource_versions[DeviceResource.Syringe]).toBe(after.device.value.resources.SYRINGE.resource_version);
  expect(progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
    valve_version: after.device.value.liquid_path.valve.valve_version, liquid_path_version: after.device.value.liquid_path.version });
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
  const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
  for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };

describe("固定水源取液安全抬针", () => {
  it("独立模拟 Pico 在预留刷盘后执行一次 MZ，来源库存依赖保留且完整重放同值", async () => {
    const env = await setup(100, true), before = views(env), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.position.execute(request(env)); await entered.promise;
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before);
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded });
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -100 } });
      expectCompletedLift(env, before);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("安全高度缺少 Z 运动版本时只提交任务，直接进入 valve 且不派发", async () => {
    const env = await setup(0, true), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      expect(before.device.value.resources.Z.resource_version).toBeNull();
      expect(await env.position.advance(advanceRequest(env))).toMatchObject({ status: Status.Succeeded });
      expect(submit).not.toHaveBeenCalled(); expect(env.current().device).toEqual(before.device); expectCompletedLift(env, before);
    } finally { await env.port.close(); }
  }, 30000);
  it("设备或针筒依赖失效、来源错误及预算不符时保留原状态", async () => {
    const env = await setup(), input = env.current(), before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
    try {
      const edits = [(copy: typeof input) => Reflect.set(copy.device.value, "device_state_version", copy.device.value.device_state_version + 1),
        (copy: typeof input) => Reflect.set(copy.task.value.progress!.dependency_versions.resource_versions, DeviceResource.Syringe, 99),
        (copy: typeof input) => {
          const parent = copy.task.value.progress;
          if (parent?.action !== ActionType.Water || parent.completed || parent.transfer_progress === null) throw new Error("Water fixture required.");
          Reflect.set(parent.transfer_progress, "location", { kind: TransferLocationKind.Source, source_id: fixtureId(44) });
        },
        (copy: typeof input) => Reflect.set(copy.task.value.progress!.dependency_versions.sources[0]!, "source_version", 99),
        (copy: typeof input) => Reflect.set(copy.task.value.budgets[0]!, "reserved_steps", "100")];
      for (const edit of edits) {
        const copy = structuredClone(input); edit(copy);
        expect(() => WaterPositionReservation.create({ ...copy, execution_identity: request(env).execution_identity })).toThrow(WaterPositionError);
      }
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it("丢失来源库存依赖的零位移草稿在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(0), before = views(env), bytes = Buffer.from(env.files.bytes);
    try {
      const candidate = prepareWaterPositionAdvance(env.current(), randomUUID(), { operation_id: randomUUID() }), copy = structuredClone(candidate);
      Reflect.set(copy.changes[0].replacement.value.progress!.dependency_versions, "sources", []);
      expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
      const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = copy;
      const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
        prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: binding.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
      expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
      expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
    } finally { await env.port.close(); }
  });
  it("预留同步失败时保持准备状态，不派发且阻塞实例", async () => {
    const env = await setup(), before = views(env), submit = vi.spyOn(env.port, "submit"), execution = request(env);
    try {
      env.files.syncFault = fault;
      expect(await env.position.execute(execution)).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.position.execute(execution)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("结算同步失败时保留 source/lift 在途单元及未知位置候选", async () => {
    const env = await setup(), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => {
        const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (record.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault;
      };
      expect(await env.position.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      const after = views(env); expect(submit).toHaveBeenCalledTimes(1); expect(after.task.value.inflight_unit).not.toBeNull();
      expect(after.task.value.progress).toMatchObject({ stage: "source", transfer_progress: { stage: TransferStage.Lift },
        dependency_versions: { sources: before.task.value.progress!.dependency_versions.sources } });
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, candidate: { value: 100 } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
      expect(await env.position.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  });
  it("零位移同步失败时保留 source/lift，设备保持原值", async () => {
    const env = await setup(0), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.syncFault = fault;
      expect(await env.position.advance(advanceRequest(env))).toMatchObject({ status: Status.Blocked, code: Code.AdvanceNotDurable });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
});
