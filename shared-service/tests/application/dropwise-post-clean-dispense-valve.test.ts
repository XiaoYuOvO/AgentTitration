import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { AddCleanValveContext } from "../../src/application/actions/clean-valve-context.js";
import { DeliveredPostCleanContext } from "../../src/application/actions/delivered-post-clean-context.js";
import { DeliveredPostCleanDispenseValveContext } from "../../src/application/actions/delivered-post-clean-dispense-valve-context.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DeliveredPostCleanDispenseValveReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-dispense-valve-transition.js";
import { DeliveredPostCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-intake-valve-transition.js";
import { deliveredPostCleanDispenseValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanDispenseValveInput as fixture } from "../fixtures/dropwise-post-clean-dispense-valve.js";
import { createDropwisePostCleanIntakePumpInput } from "../fixtures/dropwise-post-clean-intake-pump.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
function current(input: Input, reservation: DeliveredPostCleanDispenseValveReservation) {
  return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 35000 };
}

describe("滴加后置清洗首次排液阀候选", () => {
  it.each([false, true])("0/1药品来源经真实吸液和到期等待，独立后置输出双pending到ParallelDispense（已补取=%s）", completed => {
    expect(dropwiseParent(createDropwisePostCleanIntakePumpInput(completed)).dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    const input = fixture(completed), before = structuredClone(input), fixed = ValidatedTaskDefinition.create(input.task);
    if (!fixed) throw new Error("Fixed definition required.");
    const common = DeliveredPostCleanContext.createDispenseValve(input, fixed), context = DeliveredPostCleanDispenseValveContext.create(input, fixed);
    const reservation = DeliveredPostCleanDispenseValveReservation.create(input, fixed), pending = current(input, reservation), sources = dropwiseParent(input).dependency_versions.sources;
    const source = input.task.value.snapshot.sources.find(entry => entry.source_id === input.task.value.snapshot.bindings.syringe_clean);
    const stock = input.inventories.find(entry => entry.entity_id === source?.source_id);
    if (!source || !stock) throw new Error("Clean source and inventory required.");
    expect(common.progress).toEqual(context.actionProgress); expect(common.clean).toEqual(context.clean); expect(common.task).toEqual(context.task); expect(common.device).toEqual(context.device);
    expect(sources).toEqual([{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version, inventory_id: stock.entity_id, inventory_version: stock.version }]);
    expect(context.dependencies()).toEqual(intakeDependencyVersions(input.device, sources)); expect(context.command).toEqual(reservation.unit.command);
    expect(deliveredPostCleanDispenseValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation); expect(reservation.resources).toEqual([DeviceResource.Valve]);
    expect(reservation.unit.command).toEqual({ operation: NativeOperation.Valve, params: { pulse_width_us: 1900, settle_ms: 850,
      valve_version: input.device.value.liquid_path.valve.valve_version } });
    expect(input.task.value.snapshot.actions.pre_clean.dispense_us).not.toBe(1900); expect(input.task.value.snapshot.actions.transfer_valve?.dispense_us).not.toBe(1900);
    expect(input.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
      value: { source_id: source.source_id, batch_id: source.batch_id, volume_nl: { numerator: "250000", denominator: "1" } } });
    expect(reservation.reservation.changes).toHaveLength(2);
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.PostClean, portion_index: 9,
      portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.DispenseValve, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: reservation.unit.unit_id } } });
    expect(reservation.unit.next_progress.clean_progress?.stage).toBe(CleanStage.ParallelDispense);
    expect(pending.task.value.budgets).toEqual(input.task.value.budgets); expect(dropwiseParent(pending).dependency_versions.sources).toEqual(sources);
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(pending.device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    const settled = reservation.settle(pending, binding, saved(reservation), fixtureId(7943)), task = settled.changes[0].replacement, device = settled.changes[1].replacement;
    expect(settled.changes).toHaveLength(2); expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean,
      portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: null,
      clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: null } } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device));
    expect(task.value.progress?.dependency_versions.sources).toEqual(sources); expect(device.value.liquid_path.knowledge).toBe(input.device.value.liquid_path.knowledge);
    expect(device.value.liquid_path.valve.output_us.value).toBe(1900); expect(device.value.liquid_path.valve.valve_version).toBe(reservation.unit.command.params.valve_version + 2);
    expect(device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(device.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source); expect(device.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(device.value.resources).toEqual(input.device.value.resources); expect(input).toEqual(before);
  });
  it("等价清洗液分数接受，阀保持库存版本捕获且不读取实时库存", () => {
    const input = fixture(), parent = dropwiseParent(input), sources = structuredClone(parent.dependency_versions.sources);
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "500000", denominator: "2" });
    const stock = input.inventories.find(entry => entry.entity_id === sources[0]!.inventory_id);
    if (!stock) throw new Error("Clean inventory required.");
    Reflect.set(stock, "version", stock.version + 1);
    const reservation = DeliveredPostCleanDispenseValveReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7943));
    expect(result.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(sources);
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(result.changes).toHaveLength(2);
  });
  it("未到期、非空期限及旧清洗入口拒绝准备", () => {
    const waiting = fixture(false, false);
    expect(dropwiseParent(waiting).clean_progress).toMatchObject({ stage: CleanStage.Settle, deadline_at: "1970-01-01T00:00:34.750Z" });
    expect(() => DeliveredPostCleanContext.createFilled(waiting)).not.toThrow(); expect(() => DeliveredPostCleanDispenseValveReservation.create(waiting)).toThrow();
    const input = fixture(); expect(() => DeliveredPostCleanContext.create(input)).toThrow(); expect(() => DeliveredPostCleanContext.createFilled(input)).toThrow();
    expect(() => DeliveredPostCleanIntakeValveReservation.create(input)).toThrow(); expect(() => AddCleanValveContext.create(input)).toThrow(); expect(() => AddCleanValveContext.createPostDispense(input)).toThrow();
    Reflect.set(dropwiseParent(input).clean_progress!, "deadline_at", new Date(34750).toISOString());
    expect(() => DeliveredPostCleanContext.createDispenseValve(input)).toThrow();
  });
  it("错误来源捕获、内容、预算和阶段拒绝准备", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(dropwiseParent(input).dependency_versions, "sources", []),
      input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_version", 999),
      input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "inventory_id", fixtureId(7999)),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(7999)),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(7999)),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(dropwiseParent(input), "portion_steps", "2"),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "stage", CleanStage.ParallelDispense),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 2),
    ];
    for (const mutate of mutations) { const input = fixture(); expect(mutate(input)).toBe(true); expect(() => DeliveredPostCleanDispenseValveReservation.create(input)).toThrow(); }
  });
  it("旧设备依赖、无许可、未知内容和错误废液位拒绝准备", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      input => Reflect.set(input.device.value.armed, "value", false),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents, "knowledge", StateCertainty.Unknown),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      input => Reflect.set(input.device.value.liquid_path.valve, "valve_version", null),
    ];
    for (const mutate of mutations) { const input = fixture(); expect(mutate(input)).toBe(true); expect(() => DeliveredPostCleanDispenseValveReservation.create(input)).toThrow(); }
  });
  it("错误输出、旧版本、稳定不足、非完整证据、UNKNOWN和旧实体拒绝结算", () => {
    const input = fixture(), reservation = DeliveredPostCleanDispenseValveReservation.create(input), pending = current(input, reservation);
    for (const values of [{ applied_us: 1901 }, { valve_version: reservation.unit.command.params.valve_version }, { settle_elapsed_ms: 849 }]) {
      const fact = saved(reservation), observation = fact.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok)
        throw new Error("Valve success required.");
      Object.assign(observation.result.payload, values); expect(() => reservation.settle(pending, binding, fact, fixtureId(7943))).toThrow();
    }
    for (const values of [{ effect: Effect.Partial }, { basis: EvidenceBasis.Software }, { result_code: TerminalCode.Unknown }]) {
      const fact = saved(reservation); if (fact.fact.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal required.");
      Object.assign(fact.fact.observation.result, values); expect(() => reservation.settle(pending, binding, fact, fixtureId(7943))).toThrow();
    }
    for (const stale of [{ ...pending, task: input.task }, { ...pending, device: input.device }])
      expect(() => reservation.settle(stale, binding, saved(reservation), fixtureId(7943))).toThrow();
    expect(() => reservation.settle(pending, { ...binding, operation_id: fixtureId(7999) }, saved(reservation), fixtureId(7943))).toThrow();
  });
});
