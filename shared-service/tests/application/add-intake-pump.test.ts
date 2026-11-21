import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextError } from "../../src/application/actions/water-pump-context.js";
import { AddIntakePumpReservation } from "../../src/application/tasks/transfer/add-intake-pump-transition.js";
import { addIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddIntakePumpContext as fixture } from "../fixtures/add-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

function current(reservation: AddIntakePumpReservation) {
  const changes = reservation.reservation.changes;
  return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 15000 };
}
function settle(reservation: AddIntakePumpReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6601)); }
function inventory(input: ReturnType<typeof fixture>) {
  const value = input.inventories.find(entry => entry.entity_id === input.task.value.progress!.dependency_versions.sources[0]!.inventory_id);
  if (!value) throw new Error("Grid inventory required."); return value;
}
function rehash(input: ReturnType<typeof fixture>) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
describe("添加首次网格来源取液候选", () => {
  it("预留保持零预算与库存剩余量，成功进入安全抬针并确认本批来源", () => {
    const input = fixture(), before = structuredClone(input), reservation = AddIntakePumpReservation.create(input), reserved = current(reservation), result = settle(reservation);
    expect(addIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reserved.task.value).toMatchObject({ inflight_unit: { unit_id: binding.unit_id }, progress: { stage: AddStage.Aspirate,
      pending_unit_id: binding.unit_id, transfer_progress: { stage: TransferStage.Pump, pending_unit_id: binding.unit_id, confirmed_steps: "0" } } });
    expect(reserved.inventory.value).toMatchObject({ remaining: inventory(input).value.remaining, reserved: { numerator: "2500", denominator: "1" } });
    expect(reserved.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: { volume_nl: { numerator: "0", denominator: "1" } } } });
    const [task, device, stock] = result.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Aspirate, delivered_steps: "0", pending_unit_id: null,
      transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", selected_steps: "100", pending_unit_id: null },
      dependency_versions: { sources: [{ inventory_version: stock.replacement.version }] } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, invalidated_by: null,
      syringe_contents: { value: { volume_nl: { numerator: "2500", denominator: "1" }, source_id: stock.entity_id, batch_id: stock.replacement.value.batch_id } },
      last_source: { source_id: stock.entity_id, batch_id: stock.replacement.value.batch_id }, skip_basis: { kind: "same_source", action: "add" } });
    expect(stock.replacement.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    for (const value of [reserved.task, task.replacement]) expect(value.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true); expect(input).toEqual(before);
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("资源方向 %s 按固定配置执行", direction => {
    const input = structuredClone(fixture()); Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", direction);
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "min_position", -1000000); rehash(input);
    const reservation = AddIntakePumpReservation.create(input), result = settle(reservation), before = input.device.value.resources.SYRINGE.position.value!;
    expect(reservation.unit.command.params.delta_steps).toBe(100 * direction);
    expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(before + 100 * direction);
  });
  it("有理数库存扣减精确，成功释放本次占用并保留原占用", () => {
    const input = structuredClone(fixture()), stock = inventory(input);
    Reflect.set(stock.value, "remaining", { numerator: "10000", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "2", denominator: "3" });
    const reservation = AddIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "7502", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "2500", denominator: "3" }, reserved: { numerator: "2", denominator: "3" } });
  });
  it("旧库存、可用量不足、非空针筒及错误位置或阀输出均阻止取液", () => {
    const input = fixture(), edits = [
      (copy: typeof input) => Reflect.set(inventory(copy), "version", inventory(copy).version + 1),
      (copy: typeof input) => Reflect.set(inventory(copy).value, "reserved", inventory(copy).value.remaining),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (copy: typeof input) => Reflect.set(copy.device.value.resources.Z.position, "value", 0),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.valve.output_us, "value", 1500),
    ];
    for (const edit of edits) { const copy = structuredClone(input); edit(copy); expect(() => AddIntakePumpReservation.create(copy)).toThrow(PumpContextError); }
    const capacity = structuredClone(input); Reflect.set(capacity.task.value.snapshot.actions, "syringe_capacity_nl", "1"); rehash(capacity);
    expect(() => AddIntakePumpReservation.create(capacity)).toThrow();
  });
  it("不完整执行、UNKNOWN及错误身份阻止结算", () => {
    const reservation = AddIntakePumpReservation.create(fixture()), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump success required.");
    const result = observation.result;
    expect(() => reservation.settle(state, { ...binding, operation_id: fixtureId(6699) }, good, fixtureId(6601))).toThrow(PumpContextError);
    for (const altered of [{ ...result, payload: { ...result.payload, sent_steps: 99 } },
      { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const])
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(6601))).toThrow(PumpContextError);
    expect(state).toEqual(current(reservation));
  });
  it("任一当前实体变化阻止结算，外部库存修改不改变原基值", () => {
    const input = structuredClone(fixture()), reservation = AddIntakePumpReservation.create(input), state = current(reservation);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } },
      { ...state, inventory: { ...state.inventory, version: state.inventory.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(6601))).toThrow(PumpContextError);
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" }); expect(settle(reservation).changes[2].replacement.value.reserved.numerator).toBe("0");
  });
});
