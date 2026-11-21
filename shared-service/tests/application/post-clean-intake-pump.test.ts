import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddPostCleanContext } from "../../src/application/actions/post-clean-position.js";
import { CleanIntakePumpReservation } from "../../src/application/tasks/cleaning/clean-intake-pump-transition.js";
import { postCleanIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { CleanWaitDecisionKind as Kind, prepareCleanWait, preparePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { prepareCleanWaitCommit } from "../../src/application/tasks/cleaning/clean-wait-factory.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createPostCleanIntakePumpContext as fixture } from "../fixtures/post-clean-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function stock(input: Input) { const value = input.inventories.find(entry => entry.value.source_id === input.task.value.snapshot.bindings.syringe_clean); if (!value) throw new Error("Clean inventory required."); return value; }
function current(reservation: CleanIntakePumpReservation) { const [task, device, inventory] = reservation.reservation.changes; return { task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 34000 }; }
function filled() { const input = fixture(), reservation = CleanIntakePumpReservation.createPost(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7710));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 34000,
    inventories: input.inventories.map(entry => entry.entity_id === result.changes[2].entity_id ? result.changes[2].replacement : entry) }; }
describe("添加后置清洗首次取液和原期限等待候选", () => {
  it("按独立后置脉冲取液，三实体预留保持已送量及添加预算", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanIntakePumpReservation.createPost(input), changes = reservation.reservation.changes;
    expect(postCleanIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 10000, speed_raw: 900 } });
    expect(input.task.value.snapshot.actions.pre_clean.aspirate.delta_steps).toBe(200000);
    expect(changes).toHaveLength(3); expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.PostClean, delivered_steps: "100",
      pending_unit_id: reservation.unit.unit_id, clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: reservation.unit.unit_id } } });
    expect(changes[1].replacement.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
    expect(changes[2].replacement.value.reserved).toEqual({ numerator: "250000", denominator: "1" });
    expect(changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
  });
  it("完整成功确认清洗液、精确扣库存并保存后置原期限", () => {
    const input = filled(), context = AddPostCleanContext.createFilled(input);
    expect(input.task.value.progress).toMatchObject({ stage: AddStage.PostClean, delivered_steps: "100", clean_progress: { stage: CleanStage.Settle, deadline_at: "1970-01-01T00:00:34.750Z" } });
    expect(input.device.value.liquid_path.syringe_contents.value).toMatchObject({ volume_nl: { numerator: "250000", denominator: "1" }, source_id: stock(input).value.source_id });
    expect(stock(fixture()).value.remaining).toEqual({ numerator: "95000000", denominator: "1" });
    expect(stock(input).value).toMatchObject({ remaining: { numerator: "94750000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(context.progress.dependency_versions.sources[0]).toMatchObject({ source_id: stock(input).value.source_id, inventory_version: stock(input).version });
    expect(input.task.value.budgets[0]).toMatchObject({ used_steps: "100", reserved_steps: "0" }); expect(() => AddPostCleanContext.create(input)).toThrow();
    expect(preparePostCleanWait({ ...input, now_ms: 34749 }, fixtureId(7711), { operation_id: fixtureId(7712) })).toEqual({ kind: Kind.Waiting, deadline_at: "1970-01-01T00:00:34.750Z", remaining_ms: 1 });
    const decision = preparePostCleanWait({ ...input, now_ms: 34750 }, fixtureId(7711), { operation_id: fixtureId(7712) }); expect(prepareCleanWaitCommit({ ...input, now_ms: 34750 }, fixtureId(7711), { operation_id: fixtureId(7712) })).toEqual(decision);
    if (decision.kind !== Kind.Advance) throw new Error("Due post-clean wait required.");
    expect(decision.draft.changes[0].replacement.value.progress).toMatchObject({ stage: AddStage.PostClean, clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null } });
    expect(decision.draft.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(() => prepareCleanWait(input, fixtureId(7711), { operation_id: fixtureId(7712) })).toThrow();
  });
  it("错误阀、位置、库存不足及已用预算失配阻止取液", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 500),
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      (input: Input) => Reflect.set(stock(input).value, "remaining", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99")]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanIntakePumpReservation.createPost(input)).toThrow();
    }
  });
  it("未完整执行或旧实体拒绝成功结算", () => {
    const input = fixture(), reservation = CleanIntakePumpReservation.createPost(input), fact = saved(reservation), observation = fact.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || !("payload" in observation.result)) throw new Error("Pump payload required.");
    expect(Reflect.set(observation.result.payload, "sent_steps", 9999)).toBe(true);
    expect(() => reservation.settle(current(reservation), binding, fact, fixtureId(7710))).toThrow();
    expect(() => reservation.settle({ ...current(reservation), inventory: stock(input) }, binding, saved(reservation), fixtureId(7710))).toThrow();
  });
  it("已填充等待核对完整依赖、原清洗量及已用预算", () => {
    for (const change of [(input: ReturnType<typeof filled>) => Reflect.set(stock(input).value, "reserved", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof filled>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof filled>) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99")]) {
      const input = structuredClone(filled()); expect(change(input)).toBe(true);
      if (input.task.value.progress?.action !== ActionType.Add) throw new Error("Add required.");
      if (stock(input).value.reserved.numerator === "1") Reflect.set(stock(input), "version", stock(input).version + 1);
      expect(() => preparePostCleanWait({ ...input, now_ms: 34750 }, fixtureId(7711), { operation_id: fixtureId(7712) })).toThrow();
    }
  });
});
