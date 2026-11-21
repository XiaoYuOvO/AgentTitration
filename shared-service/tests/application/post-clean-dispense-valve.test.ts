import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddPostCleanContext } from "../../src/application/actions/post-clean-position.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import { postCleanDispenseValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createPostCleanDispenseValveContext as fixture } from "../fixtures/post-clean-dispense-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

function current(reservation: CleanValveReservation) { return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 35000 }; }
describe("添加后置清洗首次排液阀候选", () => {
  it("独立后置输出预留两实体，保持清洗液和添加预算", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanValveReservation.createPostDispense(input), [task, device] = reservation.reservation.changes;
    expect(postCleanDispenseValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toEqual({ operation: NativeOperation.Valve, params: { pulse_width_us: 1900, settle_ms: 650, valve_version: input.device.value.liquid_path.valve.valve_version } });
    expect(task.replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null, pending_unit_id: reservation.unit.unit_id } } });
    expect(reservation.unit.next_progress.clean_progress?.stage).toBe(CleanStage.ParallelDispense);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(device.replacement.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect(device.replacement.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents); expect(input).toEqual(before);
  });
  it("完整成功进入双泵阶段，保持精确清洗液与来源依赖", () => {
    const input = fixture(), reservation = CleanValveReservation.createPostDispense(input), result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7810));
    expect(result.changes[0].replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: null,
      clean_progress: { stage: CleanStage.ParallelDispense, deadline_at: null, pending_unit_id: null } } });
    expect(result.changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(result.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(input.task.value.progress?.dependency_versions.sources);
    const path = result.changes[1].replacement.value.liquid_path;
    expect(path.knowledge).toBe(StateCertainty.Known); expect(path.valve.output_us.value).toBe(1900); expect(path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(path.last_source).toEqual(input.device.value.liquid_path.last_source); expect(result.changes[1].replacement.value.resources).toEqual(input.device.value.resources);
    expect(() => AddPostCleanContext.createFilled(input)).toThrow(); expect(() => CleanValveReservation.createPost(input)).toThrow(); expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("阶段、期限、预算或来源失配阻止排液阀准备", () => {
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99"),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.task.value.progress!.dependency_versions, "sources", []),
      (input: ReturnType<typeof fixture>) => { const parent = input.task.value.progress; if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Post-clean required.");
        return Reflect.set(parent.clean_progress, "deadline_at", new Date(34750).toISOString()); }]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanValveReservation.createPostDispense(input)).toThrow();
    }
    const input = structuredClone(fixture()), parent = input.task.value.progress;
    if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Post-clean required.");
    for (const stage of [CleanStage.Settle, CleanStage.IntakeValve, CleanStage.ParallelDispense]) {
      Reflect.set(parent.clean_progress, "stage", stage); expect(() => CleanValveReservation.createPostDispense(input)).toThrow();
    }
  });
  it("清洗液内容和废液位必须匹配，等价分数接受", () => {
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(41)),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(51)),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.position, "value", 0)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanValveReservation.createPostDispense(input)).toThrow();
    }
    const equivalent = structuredClone(fixture()); Reflect.set(equivalent.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "500000", denominator: "2" });
    expect(() => CleanValveReservation.createPostDispense(equivalent)).not.toThrow();
  });
  it("错误输出、旧阀版本、稳定不足及旧实体拒绝结算", () => {
    const input = fixture(), reservation = CleanValveReservation.createPostDispense(input), command = reservation.unit.command;
    for (const values of [{ applied_us: 1901 }, { valve_version: command.params.valve_version }, { settle_elapsed_ms: 649 }]) {
      const fact = saved(reservation), observation = fact.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || !("payload" in observation.result)) throw new Error("Valve payload required.");
      Object.assign(observation.result.payload, values); expect(() => reservation.settle(current(reservation), binding, fact, fixtureId(7810))).toThrow();
    }
    expect(() => reservation.settle({ ...current(reservation), device: input.device }, binding, saved(reservation), fixtureId(7810))).toThrow();
  });
});
