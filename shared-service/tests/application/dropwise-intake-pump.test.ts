import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextErrorCode as Code } from "../../src/application/actions/water-pump-context.js";
import { DropwiseIntakePumpReservation } from "../../src/application/tasks/transfer/dropwise-intake-pump-transition.js";
import { dropwiseIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakePumpInput as fixture } from "../fixtures/dropwise-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function current(reservation: DropwiseIntakePumpReservation) { const changes = reservation.reservation.changes;
  return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 15000 }; }
function settle(reservation: DropwiseIntakePumpReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6700)); }
function inventory(input: Input) { const value = input.inventories.find(entry => entry.entity_id === fixtureId(41)); if (!value) throw new Error("Source inventory required."); return value; }
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Dropwise || value.completed) throw new Error("Dropwise required."); return value; }
function rehash(input: Input) { const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex")); }
describe("滴加来源取液泵候选", () => {
  it.each([false, true])("预留和成功只占用新取575nl，内容保留原分数（分数=%s）", fraction => {
    const input = fixture(fraction), before = structuredClone(input), reservation = DropwiseIntakePumpReservation.create(input), pending = current(reservation), result = settle(reservation);
    expect(dropwiseIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(pending.task.value).toMatchObject({ inflight_unit: { unit_id: binding.unit_id }, progress: { stage: DropwiseStage.Aspirate, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0",
      pending_unit_id: binding.unit_id, transfer_progress: { stage: TransferStage.Pump, selected_steps: "23", confirmed_steps: "0", pending_unit_id: binding.unit_id } } });
    expect(pending.inventory.value).toMatchObject({ remaining: inventory(input).value.remaining, reserved: { numerator: "575", denominator: "1" } });
    expect(pending.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
    const [task, device, stock] = result.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0,
      pending_unit_id: null, transfer_progress: { stage: TransferStage.LiftAfter, selected_steps: "23", confirmed_steps: "23", pending_unit_id: null }, dependency_versions: { sources: [{ inventory_version: stock.replacement.version }] } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, invalidated_by: null,
      syringe_contents: { value: { volume_nl: fraction ? { numerator: "1151", denominator: "2" } : { numerator: "575", denominator: "1" }, source_id: stock.entity_id, batch_id: stock.replacement.value.batch_id } },
      last_source: { source_id: stock.entity_id }, skip_basis: { kind: CleanSkipBasisKind.SameSource, action: ActionType.Dropwise } });
    expect(stock.replacement.value.reserved).toEqual({ numerator: "0", denominator: "1" });
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
    for (const value of [pending.task, task.replacement]) expect(value.value.budgets).toEqual(before.task.value.budgets);
    expect(Object.isFrozen(task.replacement.value.progress)).toBe(true); expect(input).toEqual(before);
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("资源方向%s生成固定23脉冲的带符号命令", direction => {
    const input = fixture(); Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", direction);
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "min_position", -1000000); rehash(input);
    const reservation = DropwiseIntakePumpReservation.create(input); expect(reservation.unit.command.params.delta_steps).toBe(23 * direction);
    expect(settle(reservation).changes[1].replacement.value.resources.SYRINGE.position.value).toBe(input.device.value.resources.SYRINGE.position.value! + 23 * direction);
  });
  it("非整数标定和库存精确结算，余液不重复扣库存且保留原占用", () => {
    const input = fixture(true), stock = inventory(input), progress = parent(input), calibration = input.task.value.snapshot.calibrations.SYRINGE;
    Reflect.set(calibration, "reference_nl", "25"); Reflect.set(calibration, "reference_steps", "3");
    Reflect.set(progress, "total_steps", "69"); Reflect.set(progress, "portion_steps", "6"); rehash(input);
    Reflect.set(stock.value, "remaining", { numerator: "10000", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "2", denominator: "3" });
    const reservation = DropwiseIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "577", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "9425", denominator: "3" }, reserved: { numerator: "2", denominator: "3" } });
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1153", denominator: "6" });
  });
  it("第四份中途补取16脉冲时保留已送量、份内进度、批次和预算", () => {
    const input = fixture(true), progress = parent(input);
    Object.assign(progress, { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Reflect.set(progress.transfer_progress!, "selected_steps", "16"); Reflect.set(input.task.value.budgets[0]!, "used_steps", "7");
    const before = structuredClone(input), reservation = DropwiseIntakePumpReservation.create(input), result = settle(reservation);
    for (const task of [reservation.reservation.changes[0].replacement, result.changes[0].replacement]) {
      expect(task.value.progress).toMatchObject({ portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2,
        transfer_progress: { selected_steps: "16" } });
      expect(task.value.budgets).toEqual(before.task.value.budgets);
    }
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "400", denominator: "1" });
    expect(result.changes[2].replacement.value.remaining).toEqual({ numerator: (BigInt(inventory(input).value.remaining!.numerator) - 400n).toString(), denominator: "1" });
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "801", denominator: "2" });
    expect(input).toEqual(before);
  });
  it("旧库存、可用量不足、错来源余液、位置、阀与容量不足均拒绝", () => {
    for (const edit of [(input: Input) => Reflect.set(inventory(input), "version", inventory(input).version + 1), (input: Input) => Reflect.set(inventory(input).value, "reserved", inventory(input).value.remaining),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)), (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      (input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 1500)]) {
      const input = fixture(true); edit(input); expect(() => dropwiseIntakePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
    const capacity = fixture(true); Reflect.set(capacity.task.value.snapshot.actions, "syringe_capacity_nl", "575"); rehash(capacity);
    expect(() => dropwiseIntakePumpPolicy.createReservation(capacity)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    const stage = fixture(); Reflect.set(parent(stage).transfer_progress!, "stage", TransferStage.Valve);
    expect(() => dropwiseIntakePumpPolicy.createReservation(stage)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
  it("非完整执行、UNKNOWN及错误身份拒绝成功结算", () => {
    const reservation = DropwiseIntakePumpReservation.create(fixture(true)), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump success required.");
    const result = observation.result;
    expect(() => reservation.settle(state, { ...binding, operation_id: fixtureId(6799) }, good, fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    for (const altered of [{ ...result, payload: { ...result.payload, sent_steps: 22 } }, { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const])
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(state).toEqual(current(reservation));
  });
  it("三实体变化拒绝结算，输入修改不改变冻结库存基值", () => {
    const input = fixture(true), reservation = DropwiseIntakePumpReservation.create(input), state = current(reservation);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } }, { ...state, inventory: { ...state.inventory, version: state.inventory.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" }); expect(settle(reservation).changes[2].replacement.value.reserved).toEqual({ numerator: "0", denominator: "1" });
  });
});
