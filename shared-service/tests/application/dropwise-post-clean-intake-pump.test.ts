import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { DropwisePostCleanContext } from "../../src/application/actions/dropwise-post-clean-context.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { CleanIntakePumpReservation } from "../../src/application/tasks/cleaning/clean-intake-pump-transition.js";
import { cleanIntakeVolume } from "../../src/application/tasks/cleaning/clean-intake-pump-context.js";
import { CleanWaitDecisionKind as Kind, prepareCleanWait, preparePostCleanWait, prepareDropwisePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { prepareCleanWaitCommit } from "../../src/application/tasks/cleaning/clean-wait-factory.js";
import { DropwisePostCleanIntakePumpContext } from "../../src/application/tasks/cleaning/dropwise-post-clean-intake-pump-context.js";
import { DropwisePostCleanIntakePumpReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-intake-pump-transition.js";
import { dropwisePostCleanIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanIntakePumpInput as fixture } from "../fixtures/dropwise-post-clean-intake-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function stock(input: Input) {
  const inventory = input.inventories.find(entry => entry.value.source_id === input.task.value.snapshot.bindings.syringe_clean);
  if (!inventory) throw new Error("Clean inventory required."); return inventory;
}
function current(reservation: DropwisePostCleanIntakePumpReservation) {
  const [task, device, inventory] = reservation.reservation.changes;
  return { task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 34000 };
}
function filled(completed = false) {
  const input = fixture(completed), reservation = DropwisePostCleanIntakePumpReservation.create(input);
  const result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7931));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 34000,
    inventories: input.inventories.map(entry => entry.entity_id === result.changes[2].entity_id ? result.changes[2].replacement : entry) };
}
const wait = (input: Input, now_ms: number) => prepareDropwisePostCleanWait({ ...input, now_ms }, fixtureId(7932), { operation_id: fixtureId(7933) });

describe("滴加后置清洗首次吸液与原期限等待候选", () => {
  it.each([false, true])("来源捕获0/1均按独立后置参数三实体预留，保持最终份和药品预算（已补取=%s）", completed => {
    const input = fixture(completed); Reflect.set(stock(input).value, "reserved", { numerator: "7", denominator: "3" });
    const before = structuredClone(input), fixed = ValidatedTaskDefinition.create(input.task);
    if (!fixed) throw new Error("Fixed definition required.");
    const context = DropwisePostCleanIntakePumpContext.create(input, fixed), reservation = DropwisePostCleanIntakePumpReservation.create(input, fixed);
    const pending = current(reservation), parent = dropwiseParent(pending), source = stock(input);
    expect(dropwiseParent(input).dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(context.before.progress).toEqual(dropwiseParent(input)); expect(context.configuration).toEqual(input.task.value.snapshot.actions.post_clean);
    expect(context.amount).toEqual({ numerator: "250000", denominator: "1" }); expect(context.command).toEqual(reservation.unit.command);
    expect(context.reserved_total).toEqual({ numerator: "750007", denominator: "3" });
    expect(context.remaining_after).toEqual(cleanIntakeVolume(source.value.remaining!, context.amount, -1));
    expect(dropwisePostCleanIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation); expect(reservation.resources).toEqual([DeviceResource.Syringe]);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: 10000, speed_raw: 900 } });
    expect(input.task.value.snapshot.actions.pre_clean.aspirate.delta_steps).not.toBe(10000); expect(reservation.reservation.changes).toHaveLength(3);
    expect(pending.task.value.inflight_unit).toEqual(reservation.unit); expect(parent).toMatchObject({ stage: DropwiseStage.PostClean,
      portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.Aspirate, cycle_index: 0, cycle_count: 2, pending_unit_id: reservation.unit.unit_id, deadline_at: null } });
    expect(reservation.unit.next_progress.clean_progress).toMatchObject({ stage: CleanStage.Settle, deadline_at: null });
    expect(parent.dependency_versions).toEqual(context.dependencies());
    expect(parent.dependency_versions.sources).toEqual([{ source_id: context.source.source_id, batch_id: context.source.batch_id,
      source_version: context.source.version, inventory_id: source.entity_id, inventory_version: source.version }]);
    expect(pending.device.value.resources.SYRINGE.position.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.inventory.value.reserved).toEqual(context.reserved_total); expect(pending.inventory.value.remaining).toEqual(source.value.remaining);
    expect(pending.task.value.budgets).toEqual(input.task.value.budgets);
    const settled = reservation.settle(pending, binding, saved(reservation), fixtureId(7931));
    expect(settled.changes[2].replacement.value.reserved).toEqual({ numerator: "7", denominator: "3" });
    expect(settled.changes[2].replacement.value.remaining).toEqual(context.remaining_after); expect(input).toEqual(before);
    expect(() => CleanIntakePumpReservation.create(input)).toThrow(); expect(() => CleanIntakePumpReservation.createPost(input)).toThrow();
  });
  it.each([false, true])("完整成功精确扣清洗液并切换来源，期限仅由结算生成（已补取=%s）", completed => {
    const before = fixture(completed), input = filled(completed), inventory = stock(input), context = DropwisePostCleanContext.createFilled(input);
    const parent = dropwiseParent(input), path = input.device.value.liquid_path;
    expect(parent).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
      pending_unit_id: null, clean_progress: { stage: CleanStage.Settle, cycle_index: 0, cycle_count: 2, deadline_at: "1970-01-01T00:00:34.750Z", pending_unit_id: null } });
    expect(input.task.value.inflight_unit).toBeNull(); expect(path.syringe_contents.knowledge).toBe(StateCertainty.Known);
    expect(path.syringe_contents.value).toEqual({ volume_nl: { numerator: "250000", denominator: "1" }, source_id: inventory.value.source_id, batch_id: inventory.value.batch_id });
    expect(inventory.version).toBe(stock(before).version + 2);
    expect(inventory.value.remaining).toEqual(cleanIntakeVolume(stock(before).value.remaining!, { numerator: "250000", denominator: "1" }, -1));
    expect(inventory.value.reserved).toEqual(stock(before).value.reserved);
    expect(path.last_source).toMatchObject({ source_id: inventory.value.source_id, batch_id: inventory.value.batch_id });
    expect(path.skip_basis).toBeNull(); expect(path.invalidated_by?.reason).toBe(LiquidPathInvalidationReason.SourceChanged);
    expect(path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
    expect(context.progress.dependency_versions.sources).toMatchObject([{ source_id: inventory.value.source_id, inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
    expect(input.inventories.filter(entry => entry.entity_id !== inventory.entity_id)).toEqual(before.inventories.filter(entry => entry.entity_id !== inventory.entity_id));
    expect(input.task.value.budgets).toEqual(before.task.value.budgets); expect(() => DropwisePostCleanContext.create(input)).toThrow();
  });
  it("原期限前等待，恰好到期或迟到仅推进任务且保留最终份、预算和全部物理实体", () => {
    const input = filled(), before = structuredClone(input);
    expect(wait(input, 34749)).toEqual({ kind: Kind.Waiting, deadline_at: "1970-01-01T00:00:34.750Z", remaining_ms: 1 });
    for (const now_ms of [34750, 39750]) {
      const decision = wait(input, now_ms); expect(prepareCleanWaitCommit({ ...input, now_ms }, fixtureId(7932), { operation_id: fixtureId(7933) })).toEqual(decision);
      if (decision.kind !== Kind.Advance) throw new Error("Due wait required.");
      expect(decision.draft.changes).toHaveLength(1); const task = decision.draft.changes[0].replacement;
      expect(task.version).toBe(input.task.version + 1); expect(task.value.task_version).toBe(input.task.value.task_version + 1);
      expect(dropwiseParent({ task }).node_index).toBe(dropwiseParent(input).node_index + 1);
      expect(task.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
        clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null, cycle_index: 0 } });
      expect(task.value.budgets).toEqual(input.task.value.budgets);
    }
    expect(input).toEqual(before); expect(() => prepareCleanWait(input, fixtureId(7932), {})).toThrow(); expect(() => preparePostCleanWait(input, fixtureId(7932), {})).toThrow();
  });
  it("不安全设备、旧依赖、错误位置阀、非空针筒、库存不足及预算失配阻止准备", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 500),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      input => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      input => Reflect.set(input.device.value.armed, "value", false),
      input => Reflect.set(input.device.value.resources.SYRINGE.position, "value", input.task.value.snapshot.resource_profiles.SYRINGE.max_position),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      input => Reflect.set(stock(input).value, "remaining", { numerator: "1", denominator: "1" }),
      input => Reflect.set(stock(input).value, "reserved", stock(input).value.remaining),
      input => Reflect.set(stock(input).value, "unresolved_effects", [fixtureId(7999)]),
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 1),
    ];
    for (const mutate of mutations) { const input = fixture(); expect(mutate(input)).toBe(true); expect(() => DropwisePostCleanIntakePumpReservation.create(input)).toThrow(); }
  });
  it("不完整终态、错误绑定及旧三实体拒绝结算", () => {
    const input = fixture(), reservation = DropwisePostCleanIntakePumpReservation.create(input), pending = current(reservation);
    for (const field of ["requested_steps", "sent_steps", "board_delta", "resource_version"] as const) {
      const fact = saved(reservation), observation = fact.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok)
        throw new Error("Pump success required.");
      Reflect.set(observation.result.payload, field, field === "resource_version" ? reservation.unit.command.params.pump_version : 9999);
      expect(() => reservation.settle(pending, binding, fact, fixtureId(7931))).toThrow();
    }
    for (const invalid of [{ ...pending, task: input.task }, { ...pending, device: input.device }, { ...pending, inventory: stock(input) }])
      expect(() => reservation.settle(invalid, binding, saved(reservation), fixtureId(7931))).toThrow();
    expect(() => reservation.settle(pending, { ...binding, operation_id: fixtureId(7999) }, saved(reservation), fixtureId(7931))).toThrow();
  });
  it("等待复核清洗液来源、精确内容、库存版本和预算", () => {
    for (const mutate of [(input: Input) => Reflect.set(stock(input), "version", stock(input).version + 1),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_id", fixtureId(7999)),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22")]) {
      const input = structuredClone(filled()); expect(mutate(input)).toBe(true); expect(() => wait(input, 34750)).toThrow();
    }
  });
});
