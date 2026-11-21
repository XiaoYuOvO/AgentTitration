import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { ValveContextError } from "../../src/application/actions/water-valve-context.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { WaterValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveReservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterIntakeRuntime } from "../fixtures/water-intake-runtime.js";
import { waterPositionBinding as binding } from "../fixtures/water-position.js";

function request(env: Awaited<ReturnType<typeof waterIntakeRuntime>>) {
  const { task } = env.current(); return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: {}, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() };
}
async function setup(z = 0, worker = false) {
  const env = await waterIntakeRuntime(z, worker);
  try {
    const input = request(env), result = z === 0 ? await env.position.advance({ ...input,
      operation_id: input.execution_identity.operation_id, commit_id: input.reserve_commit_id }) : await env.position.execute(input);
    expect(result.status).toBe(WaterPositionExecutionStatus.Succeeded);
    return { ...env, valve: new WaterValveExecutor(env.options) };
  } catch (error) { await env.port.close(); throw error; }
}
type Environment = Awaited<ReturnType<typeof setup>>;
function views(env: Environment) {
  const { task, device } = env.current(); return { task, device, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) };
}
function replay(env: Environment) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
function reserveDraft(env: Environment): SimulationValveEffectDraft {
  const input = { ...env.current(), execution_identity: request(env).execution_identity }, reservation = WaterValveReservation.create(input), unit = reservation.unit;
  return valveEffectDraft(reservation.reservation, randomUUID(), { task_id: input.task.entity_id, action_id: unit.next_progress.action_id,
    unit_id: unit.unit_id, operation_id: unit.operation_id }, input.now_ms);
}
function expectRejectedReplay(env: Environment, draft: SimulationValveEffectDraft, before: ReturnType<typeof views>) {
  const source = replay(env), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1,
    prev_record_hash: boundary.record_hash, event_id: randomUUID(), service_instance_id: binding.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(before.task.entity_id)).toEqual(before.task); expect(source.readDevice(before.device.entity_id)).toEqual(before.device);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null, message: "Injected failure.", write_outcome: WriteOutcome.Uncertain };

describe("固定水源取液阀切换", () => {
  it.each([0, 100])("独立模拟 Pico 在 Z=%s 抬针后切换取液阀，刷盘后进入 aspirate/pump 且完整重放同值", async z => {
    const env = await setup(z, true), before = views(env), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = env.valve.execute(request(env)); await entered.promise;
      expect(submit).not.toHaveBeenCalled(); expect(views(env)).toEqual(before);
      released.release(); expect(await pending).toMatchObject({ status: Status.Succeeded }); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: 500, settle_ms: 500 } });
      const after = views(env), progress = after.task.value.progress;
      expect(progress).toMatchObject({ stage: WaterStage.Aspirate, delivered_steps: "0", pending_unit_id: null,
        transfer_progress: { stage: TransferStage.Pump, direction: TransferDirection.Aspirate, confirmed_steps: "0", pending_unit_id: null } });
      expect(after.task.value.inflight_unit).toBeNull(); expect(progress?.dependency_versions.sources).toEqual(before.task.value.progress?.dependency_versions.sources);
      expect(progress?.dependency_versions.resource_versions[DeviceResource.Syringe]).toBe(before.device.value.resources.SYRINGE.resource_version);
      expect(progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
        valve_version: after.device.value.liquid_path.valve.valve_version, liquid_path_version: after.device.value.liquid_path.version });
      expect(after.device.value.liquid_path.valve.output_us).toMatchObject({ knowledge: StateCertainty.Known, value: 500 });
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      const source = replay(env); expect(source.readTask(after.task.entity_id)).toEqual(after.task); expect(source.readDevice(after.device.entity_id)).toEqual(after.device);
      for (const inventory of after.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("不在安全高度、依赖或来源失效及预算不符时拒绝，输入保持原值", async () => {
    const env = await setup(), before = views(env), input = { ...env.current(), execution_identity: request(env).execution_identity };
    try {
      const edits = [(copy: typeof input) => Reflect.set(copy.device.value.resources.Z.position, "value", 100),
        (copy: typeof input) => Reflect.set(copy.task.value.progress!.dependency_versions.resource_versions, DeviceResource.Syringe, 99),
        (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.valve, "valve_version", 99),
        (copy: typeof input) => Reflect.set(copy.task.value.progress!.dependency_versions.sources[0]!, "source_version", 99),
        (copy: typeof input) => Reflect.set(copy.task.value.budgets[0]!, "reserved_steps", "100"),
        (copy: typeof input) => {
          const progress = copy.task.value.progress;
          if (progress?.action !== ActionType.Water || progress.completed || progress.transfer_progress === null) throw new Error("Water fixture required.");
          Reflect.set(progress.transfer_progress, "location", { kind: TransferLocationKind.Source, source_id: fixtureId(44) });
        }];
      for (const edit of edits) { const copy = structuredClone(input); edit(copy); expect(() => WaterValveReservation.create(copy)).toThrow(ValveContextError); }
      expect(views(env)).toEqual(before);
    } finally { await env.port.close(); }
  });
  it("错误下一父阶段及丢失来源库存依赖的预留在私存和合法哈希重放中拒绝", async () => {
    const env = await setup(), before = views(env), draft = reserveDraft(env), bytes = Buffer.from(env.files.bytes);
    try {
      const edits = [(copy: SimulationValveEffectDraft) => Reflect.set(copy.changes[0].replacement.value.inflight_unit!.next_progress, "stage", WaterStage.Dispense),
        (copy: SimulationValveEffectDraft) => Reflect.set(copy.changes[0].replacement.value.progress!.dependency_versions, "sources", [])];
      for (const edit of edits) { const copy = structuredClone(draft); edit(copy);
        expect((await env.writer.commit(copy)).status).toBe(WriteStatus.Rejected); expectRejectedReplay(env, copy, before); }
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  });
  it("预留同步失败时保留 source/valve，不派发并阻塞实例", async () => {
    const env = await setup(), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.syncFault = fault;
      expect(await env.valve.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ReserveNotDurable });
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.valve.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("结算同步失败时保留取液阀在途单元和未知输出候选", async () => {
    const env = await setup(0, true), before = views(env), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => {
        const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (record.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault;
      };
      expect(await env.valve.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      const after = views(env); expect(submit).toHaveBeenCalledTimes(1); expect(after.task.value.inflight_unit).not.toBeNull();
      expect(after.task.value.progress).toMatchObject({ stage: WaterStage.Source, transfer_progress: { stage: TransferStage.Valve },
        dependency_versions: { sources: before.task.value.progress!.dependency_versions.sources } });
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown,
        valve: { output_us: { knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.valve.output_us.value } } } });
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
      expect(await env.valve.execute(request(env))).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  }, 30000);
});
