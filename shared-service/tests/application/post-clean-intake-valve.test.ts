import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { AddCleanValveContext } from "../../src/application/actions/clean-valve-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import { postCleanIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createPostCleanIntakeValveContext as fixture } from "../fixtures/post-clean-intake-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
const validTask = createValidator(SimulationTaskEntitySchema);
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Add || value.completed || !value.clean_progress) throw new Error("Post-clean required."); return value; }
function current(input: Input, reservation: CleanValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement }; }
describe("添加后置清洗首次取液阀候选", () => {
  it("使用独立后置参数预留，完整成功进入 Aspirate 并保留预算及来源", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanValveReservation.createPost(input), pending = current(input, reservation);
    expect(postCleanIntakeValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toEqual({ operation: NativeOperation.Valve, params: { pulse_width_us: 800, settle_ms: 650, valve_version: input.device.value.liquid_path.valve.valve_version } });
    expect(input.task.value.snapshot.actions.pre_clean.intake_us).not.toBe(800); expect(input.task.value.snapshot.actions.transfer_valve?.intake_us).not.toBe(800);
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.IntakeValve, pending_unit_id: reservation.unit.unit_id, cycle_count: 2 } } });
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7610)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.PostClean, delivered_steps: "100", pending_unit_id: null,
      clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: null, cycle_index: 0, cycle_count: 2 } } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, parent(input).dependency_versions.sources));
    expect(device.value.liquid_path.valve.output_us.value).toBe(800); expect(device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(device.value.resources).toEqual(input.device.value.resources); expect(device.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true); expect(() => AddCleanValveContext.create(input)).toThrow();
  });
  it("阶段、次数、已用预算及药品来源失配拒绝", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input).clean_progress!, "stage", CleanStage.DispenseValve),
      (input: Input) => Reflect.set(parent(input).clean_progress!, "cycle_count", 1),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99"),
      (input: Input) => Reflect.set(parent(input).dependency_versions, "sources", [])]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanValveReservation.createPost(input)).toThrow();
    }
  });
  it("已送总量与唯一标定预算须匹配，结构合法的失配仍拒绝", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input), "delivered_steps", "99"),
      (input: Input) => Reflect.set(parent(input), "total_steps", "101"),
      (input: Input) => Reflect.set(input.task.value, "budgets", [...input.task.value.budgets, { ...input.task.value.budgets[0]!, budget_nl: "2600" }]),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "budget_nl", "2501"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "calibration_id", fixtureId(7699)),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "calibration_version", input.task.value.budgets[0]!.calibration_version + 1)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(validTask(input.task).valid).toBe(true);
      expect(() => CleanValveReservation.createPost(input)).toThrow();
    }
  });
  it("非空内容、错误位置、停止和许可及旧依赖阻止准备", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 0),
      (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.armed, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanValveReservation.createPost(input)).toThrow();
    }
  });
  it("输出、旧阀版本、稳定时长和 UNKNOWN 阻止成功结算", () => {
    const input = fixture(), reservation = CleanValveReservation.createPost(input);
    for (const field of ["applied_us", "valve_version", "settle_elapsed_ms"] as const) {
      const fact = saved(reservation), observation = fact.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve success required.");
      expect(Reflect.set(observation.result.payload, field, field === "applied_us" ? 801 : field === "valve_version" ? reservation.unit.command.params.valve_version : 649)).toBe(true);
      expect(() => reservation.settle(current(input, reservation), binding, fact, fixtureId(7610))).toThrow();
    }
    const unknown = saved(reservation); if (unknown.fact.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal required.");
    expect(Reflect.set(unknown.fact.observation.result, "result_code", TerminalCode.Unknown)).toBe(true);
    expect(() => reservation.settle(current(input, reservation), binding, unknown, fixtureId(7610))).toThrow();
  });
  it("旧实体和错误绑定拒绝成功结算", () => {
    const input = fixture(), reservation = CleanValveReservation.createPost(input);
    expect(() => reservation.settle(input, binding, saved(reservation), fixtureId(7610))).toThrow();
    expect(() => reservation.settle(current(input, reservation), { ...binding, operation_id: fixtureId(7699) }, saved(reservation), fixtureId(7610))).toThrow();
  });
});
