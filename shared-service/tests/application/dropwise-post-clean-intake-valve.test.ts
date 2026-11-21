import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AddCleanValveContext } from "../../src/application/actions/clean-valve-context.js";
import { DeliveredPostCleanContext } from "../../src/application/actions/delivered-post-clean-context.js";
import { DeliveredPostCleanIntakeValveContext } from "../../src/application/actions/delivered-post-clean-intake-valve-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DeliveredPostCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-intake-valve-transition.js";
import { deliveredPostCleanIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanIntakeValveInput as fixture } from "../fixtures/dropwise-post-clean-intake-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
const validTask = createValidator(SimulationTaskEntitySchema);
function current(input: Input, reservation: DeliveredPostCleanIntakeValveReservation) {
  return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
describe("滴加后置清洗首次取液阀候选", () => {
  it.each([false, true])("独立后置参数及两级预留成功进入 Aspirate，保持最终份与计量（已补取=%s）", completed => {
    const input = fixture(completed), before = structuredClone(input), common = DeliveredPostCleanContext.create(input), context = DeliveredPostCleanIntakeValveContext.create(input);
    const reservation = DeliveredPostCleanIntakeValveReservation.create(input), pending = current(input, reservation), sources = dropwiseParent(input).dependency_versions.sources;
    expect(sources).toHaveLength(completed ? 1 : 0); expect(common.progress).toEqual(context.actionProgress); expect(common.clean).toEqual(context.clean);
    expect(common.task).toEqual(context.task); expect(common.device).toEqual(context.device); expect(common.definition.snapshot).toEqual(input.task.value.snapshot);
    expect(context.dependencies().sources).toEqual(sources); expect(deliveredPostCleanIntakeValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.resources).toEqual([DeviceResource.Valve]); expect(reservation.unit.command).toEqual({ operation: NativeOperation.Valve,
      params: { pulse_width_us: 800, settle_ms: 650, valve_version: input.device.value.liquid_path.valve.valve_version } });
    expect(input.task.value.snapshot.actions.pre_clean.intake_us).not.toBe(800); expect(input.task.value.snapshot.actions.transfer_valve?.intake_us).not.toBe(800);
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.PostClean, portion_index: 9,
      portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 0, cycle_count: 2, pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.task.value.budgets).toEqual(input.task.value.budgets); expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(pending.device.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(pending.task.value.progress?.dependency_versions.sources).toEqual(sources);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7921)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(result.changes).toHaveLength(2); expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean,
      portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: null,
      clean_progress: { stage: CleanStage.Aspirate, cycle_index: 0, cycle_count: 2, pending_unit_id: null } } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, sources));
    expect(device.value.liquid_path.knowledge).toBe(input.device.value.liquid_path.knowledge); expect(device.value.liquid_path.valve.output_us.value).toBe(800);
    expect(device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents); expect(device.value.resources).toEqual(input.device.value.resources);
    expect(device.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source); expect(input).toEqual(before);
    expect(Object.isFrozen(task.value.progress)).toBe(true); expect(Object.isFrozen(context.device.value.liquid_path)).toBe(true);
    expect(() => AddCleanValveContext.create(input)).toThrow(); expect(() => AddCleanValveContext.createPost(input)).toThrow();
  });
  const invalid: [string, (input: Input) => unknown][] = [
    ["阶段", input => Reflect.set(dropwiseParent(input).clean_progress!, "stage", CleanStage.DispenseValve)],
    ["次数", input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_count", 1)],
    ["零次数", input => Reflect.set(input.task.value.plan.move_list[0]!, "post_clean_count", 0)],
    ["循环下标", input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 1)],
    ["最终份量", input => Reflect.set(dropwiseParent(input), "portion_steps", "2")],
    ["累计量", input => Reflect.set(dropwiseParent(input), "delivered_steps", "22")],
    ["已用预算", input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22")],
    ["预留预算", input => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1")],
    ["来源", input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_id", fixtureId(7999))],
  ];
  it.each(invalid)("%s 结构合法但业务失配时拒绝", (_name, mutate) => {
    const input = fixture(true); expect(mutate(input)).toBe(true); expect(validTask(input.task).valid).toBe(true);
    expect(() => DeliveredPostCleanIntakeValveReservation.create(input)).toThrow();
  });
  it("非空、Unknown、旧依赖和错误位置阻止准备", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value, "liquid_path", createActionContext().device.value.liquid_path),
      (input: Input) => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      (input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 0)]) {
      const input = fixture(); expect(mutate(input)).toBe(true); expect(() => DeliveredPostCleanIntakeValveReservation.create(input)).toThrow();
    }
  });
  it("错误输出、旧阀版本、稳定不足及 UNKNOWN 不结算", () => {
    const input = fixture(), reservation = DeliveredPostCleanIntakeValveReservation.create(input), pending = current(input, reservation);
    for (const field of ["applied_us", "valve_version", "settle_elapsed_ms"] as const) {
      const fact = saved(reservation), observation = fact.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok)
        throw new Error("Valve success required.");
      expect(Reflect.set(observation.result.payload, field, field === "applied_us" ? 801 : field === "valve_version" ? reservation.unit.command.params.valve_version : 649)).toBe(true);
      expect(() => reservation.settle(pending, binding, fact, fixtureId(7921))).toThrow();
    }
    const unknown = saved(reservation); if (unknown.fact.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal required.");
    Reflect.set(unknown.fact.observation.result, "result_code", TerminalCode.Unknown);
    expect(() => reservation.settle(pending, binding, unknown, fixtureId(7921))).toThrow();
    expect(() => reservation.settle(input, binding, saved(reservation), fixtureId(7921))).toThrow();
    expect(() => reservation.settle(pending, { ...binding, operation_id: fixtureId(7999) }, saved(reservation), fixtureId(7921))).toThrow();
  });
});
