import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { DeviceUnitSchema } from "../../../contracts/src/execution-unit.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/core/index.js";
import { WaterPumpContext } from "../../src/application/actions/water/index.js";
import { PumpContextError } from "../../src/application/actions/transfer/index.js";
import { WaterPositionReservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpReservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import type { SavedPumpObservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import { WaterValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import type { DeviceEvidence } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";
import { createWaterPumpContext as fixture, createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

function current(input: ActionContext, reservation: WaterPumpReservation): ActionContext {
  return { ...input, now_ms: 2000, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Water || progress.completed || !progress.transfer_progress) throw new Error("Water transfer unavailable."); return progress;
}
function rehash(input: ActionContext) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
describe("加水排液泵纯预留与成功结算", () => {
  it("单元使用固定针筒参数及带符号去向，预留不确认液量和预算", () => {
    const input = fixture(), before = structuredClone(input), reservation = WaterPumpReservation.create(input), { unit } = reservation;
    expect(createValidator(DeviceUnitSchema)(unit).valid).toBe(true);
    expect(unit.command).toEqual({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -100, speed_raw: 500, pump_version: 2, valve_version: 4, timeout_ms: input.task.value.snapshot.resource_profiles.SYRINGE.operation_timeout_ms } });
    expect(unit.member_effects).toMatchObject([{ kind: MemberEffectKind.Dispense, requested_steps: "-100", source_id: fixtureId(43),
      destination: { kind: EffectDestinationKind.Target, tube_id: 0 }, liquid_path_effect: LiquidPathEffect.Update }]);
    const [task, device] = reservation.reservation.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: unit, progress: { delivered_steps: "0", stage: WaterStage.Dispense,
      pending_unit_id: unit.unit_id, transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: unit.unit_id } } });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.resources.SYRINGE).toMatchObject({ position: { knowledge: StateCertainty.Unknown, candidate: { value: 100 } },
      board_position: { knowledge: StateCertainty.Unknown, candidate: { value: 0 } }, stopped: { knowledge: StateCertainty.Unknown, candidate: { value: true } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown,
      syringe_contents: { knowledge: StateCertainty.Unknown, candidate: { value: input.device.value.liquid_path.syringe_contents.value } } });
    expect(device.replacement.value.liquid_path.valve).toEqual(input.device.value.liquid_path.valve);
    expect(reservation.resources).toEqual([DeviceResource.Syringe]); expect(Object.isFrozen(unit.next_progress)).toBe(true); expect(input).toEqual(before);
  });
  it("完整成功确认预算和余量，只推进抬针并保留原来源及动作依据", () => {
    const input = fixture(), before = structuredClone(input), reservation = WaterPumpReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1412));
    const task = result.changes[0].replacement, device = result.changes[1].replacement, path = device.value.liquid_path, previous = input.device.value.liquid_path;
    expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, action_result: null, input_event_ids: [fixtureId(1410)] });
    expect(task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: null, budgets: [{ budget_nl: "2500", used_steps: "100", reserved_steps: "0" }],
      progress: { completed: false, delivered_steps: "100", pending_unit_id: null, transfer_progress: { stage: TransferStage.PostLift, confirmed_steps: "100", pending_unit_id: null } } });
    expect(device.value.resources.SYRINGE).toMatchObject({ resource_version: 4, position: { knowledge: StateCertainty.Known, value: 0 },
      board_position: { knowledge: StateCertainty.Known, value: -100 }, stopped: { knowledge: StateCertainty.Known, value: true } });
    expect(path).toMatchObject({ knowledge: StateCertainty.Known, version: previous.version + 2,
      syringe_contents: { basis: PhysicalBasis.CommandDerived, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: fixtureId(43), batch_id: null } },
      invalidated_by: null, skip_basis: { liquid_path_version: previous.version + 2 } });
    expect(path.syringe_contents.evidence_ids).toContain(fixtureId(1410)); expect(path.last_source).toEqual(previous.last_source); expect(path.last_completed_action).toEqual(previous.last_completed_action);
    expect(path.valve).toEqual(previous.valve); expect(input).toEqual(before); expect(result.changes).toHaveLength(2);
    expect(() => WaterPositionReservation.create({ ...input, task, device })).not.toThrow();
  });
  it("精确扣减保留不足 1 nl 的已知余量并约分", () => {
    const input = structuredClone(fixture()), contents = input.device.value.liquid_path.syringe_contents;
    if (contents.knowledge !== StateCertainty.Known) throw new Error("Known contents unavailable.");
    Reflect.set(contents.value, "volume_nl", { numerator: "5001", denominator: "2" });
    const reservation = WaterPumpReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1412));
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1", denominator: "2" });
  });
  it.each([{ total: "100", volume_ml: 0.0025, budget_nl: "2500" }, { total: "150", volume_ml: 0.00375, budget_nl: "3750" }])("总量 $total 的后续批次累计记账并只确认本批脉冲", ({ total, volume_ml, budget_nl }) => {
    const input = structuredClone(fixture()), progress = parent(input), transfer = progress.transfer_progress!, budget = input.task.value.budgets[0]!;
    Reflect.set(input.task.value.plan.move_list[0]!, "volume_ml", volume_ml);
    Object.assign(progress, { total_steps: total, delivered_steps: "40", batch_steps: "60", batch_index: 1 });
    Reflect.set(transfer, "selected_steps", "60"); Object.assign(budget, { budget_nl, used_steps: "40", reserved_steps: "60" });
    const reservation = WaterPumpReservation.create(input), reserved = current(input, reservation);
    expect(reserved.task.value.budgets).toMatchObject([{ used_steps: "40", reserved_steps: "60" }]);
    expect(reserved.task.value.progress).toMatchObject({ delivered_steps: "40", transfer_progress: { confirmed_steps: "0" } });
    const result = reservation.settle(reserved, binding, saved(reservation), fixtureId(1412)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value.budgets).toMatchObject([{ budget_nl, used_steps: "100", reserved_steps: "0" }]);
    expect(task.value.progress).toMatchObject({ total_steps: total, delivered_steps: "100", completed: false, transfer_progress: { stage: TransferStage.PostLift, selected_steps: "60", confirmed_steps: "60" } });
    expect(device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1000", denominator: "1" });
    expect(() => WaterPositionReservation.create({ ...input, task, device })).not.toThrow();
  });
  it("固定取液方向反向后，排液命令采用相反符号", () => {
    const input = structuredClone(fixture()); Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", AxisDirection.Negative); rehash(input);
    expect(WaterPumpReservation.create(input).unit.command.params.delta_steps).toBe(100);
  });
  it("已有失效依据保持原值，成功不恢复清洗跳过资格", () => {
    const input = structuredClone(fixture()), path = input.device.value.liquid_path, invalidated = { operation_id: fixtureId(1450), event_id: fixtureId(1451), reason: LiquidPathInvalidationReason.ExternalOperation };
    Reflect.set(path, "invalidated_by", invalidated);
    const reservation = WaterPumpReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1412));
    expect(result.changes[1].replacement.value.liquid_path.invalidated_by).toEqual(invalidated);
    expect(result.changes[1].replacement.value.liquid_path.skip_basis).toEqual(path.skip_basis);
  });
  it.each([
    { name: "预算预留不足", mutate: (input: ActionContext) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "99") },
    { name: "已用与父进度失配", mutate: (input: ActionContext) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "1") },
    { name: "批次选量失配", mutate: (input: ActionContext) => Reflect.set(parent(input), "batch_steps", "99") },
    { name: "已送加本批超过总量", mutate: (input: ActionContext) => Reflect.set(parent(input), "delivered_steps", "1") },
    { name: "阀输出失配", mutate: (input: ActionContext) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 500) },
    { name: "针筒能力缺失", mutate: (input: ActionContext) => Reflect.set(input.device.value.capabilities.SYRINGE, "value", false) },
    { name: "行程不足", mutate: (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE.position, "value", 0) },
    { name: "位置离开目标", mutate: (input: ActionContext) => Reflect.set(input.device.value.resources.Z.position, "value", 0) },
    { name: "旧液路依赖", mutate: (input: ActionContext) => Reflect.set(parent(input).dependency_versions, "liquid_path_version", 1) },
  ])("$name 拒绝准备", ({ mutate }) => { const input = structuredClone(fixture()); mutate(input); expect(() => WaterPumpReservation.create(input)).toThrow(PumpContextError); });
  it("错误来源与不足余量拒绝准备", () => {
    for (const update of [{ source_id: fixtureId(44) }, { volume_nl: { numerator: "2499", denominator: "1" } }]) {
      const input = structuredClone(fixture()), contents = input.device.value.liquid_path.syringe_contents;
      if (contents.knowledge !== StateCertainty.Known) throw new Error("Known contents unavailable.");
      Object.assign(contents.value, update); expect(() => WaterPumpContext.create(input)).toThrow(PumpContextError);
    }
  });
  it.each([
    { name: "原实例失配", mutate: (value: SavedPumpObservation) => Reflect.set(value.fact, "originating_service_instance_id", fixtureId(1450)) },
    { name: "通信代次失配", mutate: (value: SavedPumpObservation) => Reflect.set(value.fact, "observed_communication_generation", fixtureId(1450)) },
    { name: "Pico 编号失配", mutate: (value: SavedPumpObservation) => Reflect.set(value.fact, "pico_request_id", 99) },
    { name: "回执事件失配", mutate: (value: SavedPumpObservation) => Reflect.set(value.receipt, "event_id", fixtureId(1450)) },
  ])("$name 拒绝结算并保留原预留", ({ mutate }) => {
    const input = fixture(), reservation = WaterPumpReservation.create(input), state = current(input, reservation), evidence = structuredClone(saved(reservation)), before = structuredClone(state);
    mutate(evidence); expect(() => reservation.settle(state, binding, evidence, fixtureId(1412))).toThrow(PumpContextError); expect(state).toEqual(before);
  });
  it.each([TerminalCode.Unknown, TerminalCode.Rejected])("%s 拒绝成功结算", code => {
    const input = fixture(), reservation = WaterPumpReservation.create(input), evidence = structuredClone(saved(reservation));
    if (evidence.fact.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal unavailable.");
    Reflect.set(evidence.fact.observation.result, "result_code", code);
    Reflect.set(evidence.fact.observation.result, "effect", code === TerminalCode.Unknown ? Effect.Unknown : Effect.None);
    Reflect.set(evidence.fact.observation.result, "basis", code === TerminalCode.Unknown ? EvidenceBasis.Unknown : EvidenceBasis.Software);
    if (code === TerminalCode.Rejected) Reflect.deleteProperty(evidence.fact.observation.result, "payload");
    expect(() => reservation.settle(current(input, reservation), binding, evidence, fixtureId(1412))).toThrow(PumpContextError);
  });
  it("部分脉冲与篡改当前实体拒绝结算", () => {
    const input = fixture(), reservation = WaterPumpReservation.create(input), evidence = structuredClone(saved(reservation)), state = current(input, reservation);
    if (evidence.fact.observation.kind !== ObservationKind.Terminal || !("payload" in evidence.fact.observation.result)) throw new Error("Payload unavailable.");
    Reflect.set(evidence.fact.observation.result.payload, "sent_steps", -99);
    expect(() => reservation.settle(state, binding, evidence, fixtureId(1412))).toThrow(PumpContextError);
    expect(() => reservation.settle({ ...state, device: { ...state.device, version: state.device.version + 1 } }, binding, saved(reservation), fixtureId(1412))).toThrow(PumpContextError);
  });
  it("独立模拟 Pico 连续下针、切阀和排液，原事实支持精确结算及抬针候选", async () => {
    const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 100 });
    try {
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(WaterPositionExecutionStatus.Succeeded);
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(WaterPositionExecutionStatus.Succeeded); await env.motion();
      const valve = await new WaterValveExecutor(env.options).execute({ task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version,
        identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, execution_identity: { unit_id: fixtureId(1420), operation_id: fixtureId(1421) },
        reserve_commit_id: fixtureId(1422), settle_commit_id: fixtureId(1423), correlation: {} });
      expect(valve.status).toBe(WaterValveExecutionStatus.Succeeded);
      const before = env.current(), reservation = WaterPumpReservation.create({ ...before, execution_identity: binding }), unit = reservation.unit;
      const observations: DeviceEvidence[] = [], unsubscribe = env.port.observe(evidence => { if (evidence.operation_id === unit.operation_id && evidence.observation.kind === ObservationKind.Terminal) observations.push(evidence); });
      try {
        const correlation = { task_id: before.task.entity_id, action_id: fixtureId(201), unit_id: unit.unit_id, operation_id: unit.operation_id };
        const ticket = env.port.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, resources: reservation.resources,
          member_effects: unit.member_effects, correlation, snapshot_refs: env.options.snapshot_refs, reservation_commit_ids: [], target_operation_id: null });
        const registered = await ticket.registered; if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Registration unavailable.");
        expect((await env.policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
        const terminal = await ticket.terminal; expect(terminal.status).toBe(DeviceTicketStatus.Terminal);
        const evidence = observations[0]; if (!evidence) throw new Error("Terminal evidence unavailable.");
        const observation = await env.policy.recordObservation(evidence, correlation); if (observation.status !== SavedObservationStatus.Saved) throw new Error("Saved evidence unavailable.");
        const state = { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: Date.now() };
        const result = reservation.settle(state, { ...binding, communication_generation: registered.communication_generation, pico_request_id: registered.pico_request_id }, observation, fixtureId(1430));
        expect(result.changes[0].replacement.value.budgets).toMatchObject([{ used_steps: "100", reserved_steps: "0" }]);
        expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
        expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(0);
        expect(() => WaterPositionReservation.create({ task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: Date.now(), execution_identity: { unit_id: fixtureId(1431), operation_id: fixtureId(1432) } })).not.toThrow();
        expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
        expect(env.input.inventories.map(inventory => env.writer.readInventory(inventory.entity_id))).toEqual(env.input.inventories);
      } finally { unsubscribe(); }
    } finally { await env.port.close(); }
  }, 30000);
});
