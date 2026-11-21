import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextError } from "../../src/application/actions/water-pump-context.js";
import { CleanIntakePumpReservation } from "../../src/application/tasks/cleaning/clean-intake-pump-transition.js";
import type { SyringeIntakeCurrent } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanIntakePumpContext as fixture } from "../fixtures/clean-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

function current(reservation: CleanIntakePumpReservation): SyringeIntakeCurrent {
  const changes = reservation.reservation.changes; return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 4000 };
}
function settle(reservation: CleanIntakePumpReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(3010)); }
function inventory(input: ReturnType<typeof fixture>) {
  const value = input.inventories.find(entry => entry.value.source_id === input.task.value.snapshot.bindings.syringe_clean);
  if (!value) throw new Error("Clean inventory required."); return value;
}
describe("前置清洗针筒取液候选", () => {
  it("承接清洗阀成功，固定清洗量与目标量分离并预留三实体", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanIntakePumpReservation.create(input), changes = reservation.reservation.changes;
    expect(input.task.value.progress).toMatchObject({ total_steps: "100", clean_progress: { stage: CleanStage.Aspirate } });
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.PumpMove,
      params: { pump: DeviceResource.Syringe, delta_steps: 200000, speed_raw: 1500 } });
    expect(reservation.unit.next_progress).toMatchObject({ total_steps: "100", delivered_steps: "0", clean_progress: { stage: CleanStage.Settle, deadline_at: null } });
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: reservation.unit.unit_id, deadline_at: null } } });
    expect(changes[1].replacement.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: 0 } });
    expect(changes[1].replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: { volume_nl: { numerator: "0", denominator: "7" } } } });
    expect(changes[2].replacement.value).toMatchObject({ remaining: inventory(input).value.remaining, reserved: { numerator: "5000000", denominator: "1" } });
    expect(changes.map(change => change.replacement.version)).toEqual(changes.map(change => change.expected_version + 1));
    expect(changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
    expect(Object.isFrozen(reservation.unit.next_progress.clean_progress)).toBe(true);
  });
  it("完整成功确认清洗液和库存，记录原等待截止时间并撤销旧跳过依据", () => {
    const input = fixture(), reservation = CleanIntakePumpReservation.create(input), result = settle(reservation), [task, device, stock] = result.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0", batch_steps: "0", pending_unit_id: null,
      clean_progress: { stage: CleanStage.Settle, pending_unit_id: null, cycle_index: 0, deadline_at: "1970-01-01T00:00:04.500Z" } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, skip_basis: null,
      syringe_contents: { value: { volume_nl: { numerator: "5000000", denominator: "1" }, source_id: fixtureId(43), batch_id: null } },
      last_source: { source_id: fixtureId(43) }, invalidated_by: { operation_id: reservation.unit.operation_id, event_id: fixtureId(1410), reason: LiquidPathInvalidationReason.SourceChanged } });
    expect(input.device.value.liquid_path.skip_basis).not.toBeNull();
    expect(input.device.value.liquid_path.last_source?.source_id).toBe(fixtureId(42));
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(device.replacement.value.resources.SYRINGE.position.value).toBe(200000);
    expect(stock.replacement.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(task.replacement.value.progress?.dependency_versions).toMatchObject({ sources: [{ inventory_id: stock.entity_id, inventory_version: stock.replacement.version }] });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(Object.isFrozen(stock.replacement.value)).toBe(true);
  });
  it("精确库存与既有占用分别结算，其他占用保持原值", () => {
    const input = structuredClone(fixture()), stock = inventory(input);
    Reflect.set(stock.value, "remaining", { numerator: "15000001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "3" });
    const reservation = CleanIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "15000001", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "1", denominator: "3" }, reserved: { numerator: "1", denominator: "3" } });
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("资源方向 %s 保持同一名义清洗量", direction => {
    const input = structuredClone(fixture()), snapshot = input.task.value.snapshot;
    Reflect.set(snapshot.resource_profiles.SYRINGE, "direction", direction); Reflect.set(snapshot.resource_profiles.SYRINGE, "min_position", -200000);
    const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    const reservation = CleanIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.unit.command.params.delta_steps).toBe(200000 * direction); expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(200000 * direction);
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "5000000", denominator: "1" });
  });
  it("非空、未知、库存不足、错误阀或位置及针筒未停止均拒绝准备", () => {
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "7" }),
      (input: ReturnType<typeof fixture>) => { const path = input.device.value.liquid_path; Reflect.set(path, "knowledge", StateCertainty.Unknown);
        Reflect.set(path, "syringe_contents", { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
          candidate: null, unknown_reason: PhysicalUnknownReason.OperationUnknown }); },
      (input: ReturnType<typeof fixture>) => Reflect.set(inventory(input).value, "remaining", { numerator: "4999999", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 1500),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.SYRINGE.position, "value", 1),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(() => CleanIntakePumpReservation.create(input)).toThrow(); }
  });
  it("未完整执行、旧资源版本及 UNKNOWN 拒绝结算，保留原预留", () => {
    const reservation = CleanIntakePumpReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump success required.");
    const result = observation.result;
    for (const altered of [{ ...result, payload: { ...result.payload, sent_steps: 199999 } }, { ...result, payload: { ...result.payload, board_delta: 199999 } },
      { ...result, payload: { ...result.payload, resource_version: reservation.unit.command.params.pump_version } },
      { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const])
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(3010))).toThrow(PumpContextError);
    expect(state).toEqual(current(reservation));
  });
  it("错误身份及任一当前实体变化拒绝结算，原输入修改不改变基值", () => {
    const input = structuredClone(fixture()), reservation = CleanIntakePumpReservation.create(input), state = current(reservation), fact = saved(reservation);
    expect(() => reservation.settle(state, { ...binding, operation_id: fixtureId(3099) }, fact, fixtureId(3010))).toThrow(PumpContextError);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } },
      { ...state, inventory: { ...state.inventory, version: state.inventory.version + 1 } }]) expect(() => reservation.settle(changed, binding, fact, fixtureId(3010))).toThrow(PumpContextError);
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" });
    expect(settle(reservation).changes[2].replacement.value.remaining).toEqual({ numerator: "95000000", denominator: "1" });
  });
});
