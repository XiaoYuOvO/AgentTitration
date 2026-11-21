import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextErrorCode as Code } from "../../src/application/actions/water-pump-context.js";
import { TitrationIntakePumpContext } from "../../src/application/tasks/titration/titration-intake-pump-context.js";
import { TitrationIntakePumpReservation } from "../../src/application/tasks/titration/titration-intake-pump-transition.js";
import { titrationIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakePumpInput as fixture } from "../fixtures/titration-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function current(reservation: TitrationIntakePumpReservation) { const changes = reservation.reservation.changes;
  return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 15000 }; }
function settle(reservation: TitrationIntakePumpReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(6700)); }
function inventory(input: Input) { const value = input.inventories.find(entry => entry.entity_id === fixtureId(41)); if (!value) throw new Error("Source inventory required."); return value; }
function parent(input: Input) { const value = input.task.value.progress;
  if (value?.action !== ActionType.Titrate || value.completed || !value.transfer_progress) throw new Error("Titration intake required."); return value; }
function rehash(input: Input) { const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex")); }
describe("滴定来源取液泵候选", () => {
  it.each([false, true])("选量200000/199999完整结算，保留半纳升余液、固定预算和会话（分数=%s）", async fraction => {
    const input = await fixture(fraction), before = structuredClone(input), initial = parent(input), selected_steps = fraction ? "199999" : "200000", amount = fraction ? 4999975n : 5000000n;
    const context = TitrationIntakePumpContext.create(input), reservation = TitrationIntakePumpReservation.create(input), pending = current(reservation), result = settle(reservation);
    expect(titrationIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(BigInt(context.amount.numerator)).toBe(amount * BigInt(context.amount.denominator));
    expect(reservation.unit).toMatchObject({ node_id: initial.transfer_progress!.node_id, command: context.command });
    expect(pending.task.value).toMatchObject({ inflight_unit: { unit_id: binding.unit_id }, progress: { stage: TitrationStage.Aspirate, node_index: initial.node_index,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id,
      pending_unit_id: binding.unit_id, transfer_progress: { stage: TransferStage.Pump, selected_steps, confirmed_steps: "0", pending_unit_id: binding.unit_id } } });
    expect(pending.inventory.value).toMatchObject({ remaining: inventory(input).value.remaining, reserved: { numerator: amount.toString(), denominator: "1" } });
    expect(pending.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } });
    const [task, device, stock] = result.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Aspirate, node_index: initial.node_index + 1,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: initial.vision_session_id, pending_unit_id: null,
      transfer_progress: { stage: TransferStage.LiftAfter, selected_steps, confirmed_steps: selected_steps, pending_unit_id: null },
      dependency_versions: { sources: [{ inventory_version: stock.replacement.version }] } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, invalidated_by: null,
      syringe_contents: { value: { volume_nl: fraction ? { numerator: "9999951", denominator: "2" } : { numerator: "5000000", denominator: "1" }, source_id: stock.entity_id, batch_id: stock.replacement.value.batch_id } },
      last_source: { source_id: stock.entity_id }, skip_basis: { kind: CleanSkipBasisKind.SameSource, action: ActionType.Titrate } });
    const remaining = inventory(input).value.remaining; if (!remaining) throw new Error("Known remaining required.");
    expect(stock.replacement.value).toMatchObject({ remaining: { numerator: (BigInt(remaining.numerator) - amount).toString(), denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
    for (const value of [pending.task, task.replacement]) {
      expect(value.value.budgets).toEqual(before.task.value.budgets); expect(value.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
      expect(value.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(value.value.snapshot).toEqual(before.task.value.snapshot);
    }
    expect(Object.isFrozen(task.replacement.value.progress)).toBe(true); expect(input).toEqual(before);
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("资源方向%s生成固定200000脉冲的带符号命令", async direction => {
    const input = await fixture(); Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", direction);
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "min_position", -1000000); rehash(input);
    const reservation = TitrationIntakePumpReservation.create(input); expect(reservation.unit.command.params.delta_steps).toBe(200000 * direction);
    expect(settle(reservation).changes[1].replacement.value.resources.SYRINGE.position.value).toBe(input.device.value.resources.SYRINGE.position.value! + 200000 * direction);
  });
  it("有理数库存仅扣4999975nl新取量，保留原占用和半纳升余液", async () => {
    const input = await fixture(true), stock = inventory(input);
    Reflect.set(stock.value, "remaining", { numerator: "30000001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "2", denominator: "3" });
    const before = structuredClone(input), reservation = TitrationIntakePumpReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "14999927", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "15000076", denominator: "3" }, reserved: { numerator: "2", denominator: "3" } });
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "9999951", denominator: "2" });
    expect(result.changes[0].replacement.value.budgets).toEqual(before.task.value.budgets); expect(input).toEqual(before);
  });
  it("旧库存、可用量不足、错内容来源、未到来源及错误阀输出拒绝", async () => {
    const base = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(inventory(input), "version", inventory(input).version + 1),
      (input: Input) => Reflect.set(inventory(input).value, "reserved", inventory(input).value.remaining),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      (input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 1500)]) {
      const input = structuredClone(base); edit(input); expect(() => titrationIntakePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("错误父阶段及传输阶段映射InvalidState", async () => {
    const base = await fixture();
    for (const parentStage of [false, true]) {
      const input = structuredClone(base), progress = parent(input);
      if (parentStage) Reflect.set(progress, "stage", TitrationStage.Source); else Reflect.set(progress.transfer_progress!, "stage", TransferStage.Valve);
      expect(() => TitrationIntakePumpContext.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
      expect(() => titrationIntakePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("非完整执行、UNKNOWN及错误身份拒绝成功结算", async () => {
    const reservation = TitrationIntakePumpReservation.create(await fixture(true)), state = current(reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump success required.");
    const result = observation.result;
    expect(() => reservation.settle(state, { ...binding, operation_id: fixtureId(6799) }, good, fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    for (const altered of [{ ...result, payload: { ...result.payload, sent_steps: 199998 } }, { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } as const])
      expect(() => reservation.settle(state, binding, { ...good, fact: { ...good.fact, observation: { kind: ObservationKind.Terminal, result: altered } } }, fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(state).toEqual(current(reservation));
  });
  it("三实体变化拒绝结算，输入修改不改变冻结库存基值", async () => {
    const input = await fixture(true), reservation = TitrationIntakePumpReservation.create(input), state = current(reservation);
    for (const changed of [{ ...state, task: { ...state.task, version: state.task.version + 1 } }, { ...state, device: { ...state.device, version: state.device.version + 1 } }, { ...state, inventory: { ...state.inventory, version: state.inventory.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(6700))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" }); expect(settle(reservation).changes[2].replacement.value.reserved).toEqual({ numerator: "0", denominator: "1" });
  });
});
