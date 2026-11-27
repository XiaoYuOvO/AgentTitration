import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../contracts/src/journal.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextError } from "../../src/application/actions/transfer/index.js";
import {
  WaterIntakePumpReservation, type WaterIntakePumpCurrent, WaterValveExecutor,
} from "../../src/application/tasks/transfer/water/index.js";
import { WaterPositionExecutionStatus, WaterValveExecutionStatus } from "../../src/application/tasks/primitives/index.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import type { DeviceEvidence } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterIntakePumpContext as fixture } from "../fixtures/water-intake-pump.js";
import { waterIntakeRuntime } from "../fixtures/water-intake-runtime.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

function current(reservation: WaterIntakePumpReservation): WaterIntakePumpCurrent {
  const changes = reservation.reservation.changes;
  return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 4000 };
}
function settle(reservation: WaterIntakePumpReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(4020)); }
describe("固定水源针筒取液候选", () => {
  it("按快照放行横移高度边界并拒绝越界一步", () => {
    const input = structuredClone(fixture()), snapshot = input.task.value.snapshot;
    Reflect.set(snapshot, "z_geometry", { bottom_tip_mm: null, lateral_max_steps: 155000 });
    const { content_hash: _hash, ...content } = snapshot;
    Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    Reflect.set(input.device.value.resources.Z.position, "value", 155000);
    expect(() => WaterIntakePumpReservation.create(input)).not.toThrow();
    Reflect.set(input.device.value.resources.Z.position, "value", 155001);
    expect(() => WaterIntakePumpReservation.create(input)).toThrow(PumpContextError);
  });
  it("预留只增加入口库存占用，三个实体及未知物理候选绑定同一单元", () => {
    const input = fixture(), before = structuredClone(input), reservation = WaterIntakePumpReservation.create(input), changes = reservation.reservation.changes;
    expect(reservation.unit.command.params).toMatchObject({ pump: DeviceResource.Syringe, delta_steps: 100 });
    expect(reservation.unit).toMatchObject({ member_effects: [{ kind: "aspirate", destination: { kind: "syringe" }, requested_steps: "100" }],
      next_progress: { stage: WaterStage.Aspirate, delivered_steps: "0", transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } } });
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: { unit_id: binding.unit_id }, progress: { stage: WaterStage.Aspirate,
      pending_unit_id: binding.unit_id, transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: binding.unit_id } } });
    expect(changes[1].replacement.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: 0 } });
    expect(changes[1].replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: { volume_nl: { numerator: "0", denominator: "1" } } } });
    const original = input.inventories.find(value => value.entity_id === changes[2].entity_id)!;
    expect(changes[2].replacement.value).toMatchObject({ remaining: original.value.remaining, reserved: { numerator: "2500", denominator: "1" } });
    expect(changes.map(change => change.replacement.version)).toEqual(changes.map(change => change.expected_version + 1));
    expect(changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true); expect(Object.isFrozen(changes[2].replacement.value.reserved)).toBe(true);
  });
  it("完整成功扣库存并确认针筒来源，保持目标预算和累计已送量", () => {
    const input = fixture(), reservation = WaterIntakePumpReservation.create(input), result = settle(reservation), [task, device, inventory] = result.changes;
    expect(task.replacement.value.progress).toMatchObject({ stage: WaterStage.Aspirate, completed: false, delivered_steps: "0", pending_unit_id: null,
      transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100", pending_unit_id: null },
      dependency_versions: { sources: [{ inventory_id: inventory.entity_id, inventory_version: inventory.replacement.version }] } });
    expect(task.replacement.value.inflight_unit).toBeNull(); expect(task.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.resources.SYRINGE.position.value).toBe(100);
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, invalidated_by: null,
      syringe_contents: { value: { volume_nl: { numerator: "2500", denominator: "1" }, source_id: fixtureId(43), batch_id: null } },
      skip_basis: { kind: CleanSkipBasisKind.SameSource, evidence_ids: [fixtureId(1410)] }, last_source: { source_id: fixtureId(43) } });
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(inventory.replacement.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    expect(inventory.replacement.value.evidence_ids).toContain(fixtureId(1410)); expect(inventory.replacement.version).toBe(3);
  });
  it("后续批次保留非零累计已送量和全部目标预算，只确认本批取液", () => {
    const input = structuredClone(fixture()), progress = input.task.value.progress!;
    Reflect.set(input.task.value.plan, "move_list", [{ action: ActionType.Water, volume_ml: 0.005, target_tube: 0 }]);
    Reflect.set(progress, "total_steps", "200"); Reflect.set(progress, "delivered_steps", "40"); Reflect.set(progress, "batch_index", 1);
    Reflect.set(input.task.value.budgets[0]!, "budget_nl", "5000"); Reflect.set(input.task.value.budgets[0]!, "used_steps", "40");
    const reservation = WaterIntakePumpReservation.create(input), result = settle(reservation);
    for (const task of [reservation.reservation.changes[0].replacement, result.changes[0].replacement]) {
      expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress).toMatchObject({ delivered_steps: "40", batch_index: 1 });
    }
    expect(result.changes[0].replacement.value.progress).toMatchObject({ transfer_progress: { confirmed_steps: "100" } });
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("取液方向 %s 使用固定配置，完整成功量与命令一致", direction => {
    const input = structuredClone(fixture()), snapshot = input.task.value.snapshot;
    Reflect.set(snapshot.resource_profiles.SYRINGE, "direction", direction); Reflect.set(snapshot.resource_profiles.SYRINGE, "min_position", -1000);
    const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    const reservation = WaterIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.unit.command.params.delta_steps).toBe(100 * direction); expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(100 * direction);
  });
  it("精确分数库存和余量按本次吸入量结算，原占用保留", () => {
    const input = structuredClone(fixture()), path = input.device.value.liquid_path, inventory = input.inventories.find(value => value.entity_id === fixtureId(43))!;
    Reflect.set(path.syringe_contents, "value", { volume_nl: { numerator: "1", denominator: "3" }, source_id: fixtureId(43), batch_id: null });
    Reflect.set(inventory.value, "remaining", { numerator: "10000", denominator: "3" }); Reflect.set(inventory.value, "reserved", { numerator: "2", denominator: "3" });
    const reservation = WaterIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "7502", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "2500", denominator: "3" }, reserved: { numerator: "2", denominator: "3" } });
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "7501", denominator: "3" });
  });
  it("旧库存、库存不足、容量不足及阀或位置失效时拒绝准备", () => {
    const input = fixture(), before = structuredClone(input);
    const edits = [(copy: typeof input) => Reflect.set(copy.inventories.find(value => value.entity_id === fixtureId(43))!, "version", 2),
      (copy: typeof input) => Reflect.set(copy.inventories.find(value => value.entity_id === fixtureId(43))!.value, "remaining", { numerator: "1", denominator: "1" }),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents, "value", { volume_nl: { numerator: copy.task.value.snapshot.actions.syringe_capacity_nl, denominator: "1" }, source_id: fixtureId(43), batch_id: null }),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents, "value", { volume_nl: { numerator: "1", denominator: "1" }, source_id: fixtureId(44), batch_id: null }),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents, "value", { volume_nl: { numerator: "1", denominator: "1" }, source_id: fixtureId(43), batch_id: fixtureId(4098) }),
      (copy: typeof input) => Reflect.set(copy.inventories.find(value => value.entity_id === fixtureId(43))!.value, "batch_id", fixtureId(4098)),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.valve.output_us, "value", 1500),
      (copy: typeof input) => Reflect.set(copy.device.value.resources.Z.position, "value", 100)];
    for (const edit of edits) { const copy = structuredClone(input); edit(copy); expect(() => WaterIntakePumpReservation.create(copy)).toThrow(PumpContextError); }
    expect(input).toEqual(before);
  });
  it("本批超过单段上限或运动终点越界时拒绝生成命令", () => {
    for (const change of [{ max_delta: 99 }, { max_position: 50 }]) {
      const input = structuredClone(fixture()), snapshot = input.task.value.snapshot;
      for (const [key, value] of Object.entries(change)) Reflect.set(snapshot.resource_profiles.SYRINGE, key, value);
      const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
      expect(() => WaterIntakePumpReservation.create(input)).toThrow(PumpContextError);
    }
  });
  it("部分结果、UNKNOWN及错误身份拒绝结算，三实体预留保持原值", () => {
    const reservation = WaterIntakePumpReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump fixture required.");
    const result = observation.result;
    expect(() => reservation.settle(state, { ...binding, operation_id: fixtureId(4099) }, good, fixtureId(4020))).toThrow(PumpContextError);
    for (const altered of [{ ...result, payload: { ...result.payload, requested_steps: 99 } }, { ...result, payload: { ...result.payload, sent_steps: 99 } },
      { ...result, payload: { ...result.payload, board_delta: 99 } }, { ...result, payload: { ...result.payload, resource_version: reservation.unit.command.params.pump_version } },
      { ...result, effect: Effect.None }, { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const]) {
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(4020))).toThrow(PumpContextError);
    }
    expect(state).toEqual(current(reservation));
  });
  it("任一当前实体变化均拒绝结算，外部输入修改不改变原基值", () => {
    const input = structuredClone(fixture()), reservation = WaterIntakePumpReservation.create(input), state = current(reservation), good = saved(reservation);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } },
      { ...state, inventory: { ...state.inventory, version: state.inventory.version + 1 } }]) expect(() => reservation.settle(changed, binding, good, fixtureId(4020))).toThrow(PumpContextError);
    for (const change of [(copy: typeof state) => Reflect.set(copy.task.value.budgets[0]!, "used_steps", "1"),
      (copy: typeof state) => Reflect.set(copy.device.value.liquid_path.valve, "valve_version", 99),
      (copy: typeof state) => Reflect.set(copy.inventory.value.reserved, "numerator", "1")]) {
      const changed = structuredClone(state); change(changed);
      expect(() => reservation.settle(changed, binding, good, fixtureId(4020))).toThrow(PumpContextError);
    }
    Reflect.set(input.inventories.find(value => value.entity_id === fixtureId(43))!.value, "remaining", { numerator: "0", denominator: "1" });
    expect(settle(reservation).changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "2500", denominator: "1" });
  });
  it("独立模拟 Pico 在取液阀后执行针筒运动，纯成功候选不发布业务实体", async () => {
    const env = await waterIntakeRuntime(0, true), identity = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) };
    let unsubscribe = () => {};
    try {
      const baseRequest = () => ({ task_id: env.input.task.entity_id, expected_task_version: env.current().task.value.task_version, identity, correlation: {},
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() });
      const lift = baseRequest(); expect((await env.position.advance({ ...lift, operation_id: lift.execution_identity.operation_id, commit_id: lift.reserve_commit_id })).status).toBe(WaterPositionExecutionStatus.Succeeded);
      expect((await new WaterValveExecutor(env.options).execute(baseRequest())).status).toBe(WaterValveExecutionStatus.Succeeded);
      const before = env.current(), reservation = WaterIntakePumpReservation.create({ ...before,
        inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!), execution_identity: baseRequest().execution_identity });
      const unit = reservation.unit, observations: DeviceEvidence[] = [], correlation = { task_id: before.task.entity_id, action_id: fixtureId(201), unit_id: unit.unit_id, operation_id: unit.operation_id };
      unsubscribe = env.port.observe(evidence => { if (evidence.operation_id === unit.operation_id && evidence.observation.kind === ObservationKind.Terminal) observations.push(evidence); });
      const ticket = env.port.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, resources: reservation.resources,
        member_effects: unit.member_effects, correlation, snapshot_refs: env.options.snapshot_refs, reservation_commit_ids: [randomUUID()], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Pump registration unavailable.");
      expect((await env.policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
      const terminal = await ticket.terminal; expect(terminal.status).toBe(DeviceTicketStatus.Terminal);
      const evidence = observations[0]; if (!evidence) throw new Error("Pump observation unavailable.");
      const fact = await env.policy.recordObservation(evidence, correlation); if (fact.status !== SavedObservationStatus.Saved) throw new Error("Pump fact unavailable.");
      const result = reservation.settle(current(reservation), { operation_id: unit.operation_id, unit_id: unit.unit_id, service_instance_id: env.options.service_instance_id,
        communication_generation: registered.communication_generation, pico_request_id: registered.pico_request_id }, fact, randomUUID());
      expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(100);
      expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: WaterStage.Aspirate, transfer_progress: { stage: TransferStage.Done, confirmed_steps: "100" } });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
    } finally { unsubscribe(); await env.port.close(); }
  }, 30000);
});
