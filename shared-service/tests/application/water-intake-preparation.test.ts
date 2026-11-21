import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { InventoryUnknownReason } from "../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import { initialWaterProgress } from "../../src/application/tasks/transfer/water-lifecycle-context.js";
import { prepareWaterIntake, WaterIntakeOperation } from "../../src/application/tasks/transfer/water-intake-preparation.js";
import { WaterLifecycleError, WaterLifecycleErrorCode as Code } from "../../src/application/tasks/transfer/water-lifecycle-types.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterPumpContext } from "../fixtures/water-pump.js";

const childId = fixtureId(2800);
function context(total = 100, delivered = 0): ActionContext {
  const raw = createWaterPumpContext(), original = raw.task.value.progress, path = raw.device.value.liquid_path;
  if (original?.action !== ActionType.Water || original.completed || original.transfer_progress === null || path.knowledge !== StateCertainty.Known) throw new Error("Water fixture unavailable.");
  const task: ActionContext["task"] = { ...raw.task, value: { ...raw.task.value, plan: { ...raw.task.value.plan,
    move_list: [{ action: ActionType.Water, volume_ml: total * 25 / 1000000, target_tube: 0 }] },
    budgets: raw.task.value.budgets.map(budget => ({ ...budget, budget_nl: (total * 25).toString(), used_steps: delivered.toString(), reserved_steps: "0" })) } };
  const fixed = ValidatedTaskDefinition.create(task); if (!fixed) throw new Error("Fixed task unavailable.");
  const initial = initialWaterProgress(fixed, 0, original.node_id);
  const progress: typeof initial = delivered === 0 ? initial : { ...initial, stage: WaterStage.Dispense, delivered_steps: delivered.toString(), batch_steps: delivered.toString(),
    transfer_progress: { ...original.transfer_progress, stage: TransferStage.Done, selected_steps: delivered.toString(), confirmed_steps: delivered.toString() },
    dependency_versions: positionDependencyVersions(raw.device) };
  return { ...raw, task: { ...task, value: { ...task.value, progress } }, now_ms: 3000,
    device: { ...raw.device, value: { ...raw.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
      value: { ...path.syringe_contents.value, volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } } } } };
}
function volume(input: ActionContext, numerator: string, denominator = "1"): ActionContext {
  const path = input.device.value.liquid_path; if (path.knowledge !== StateCertainty.Known) throw new Error("Known path unavailable.");
  return { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...path, syringe_contents: { ...path.syringe_contents,
    value: { ...path.syringe_contents.value, source_id: fixtureId(43), volume_nl: { numerator, denominator } } } } } } };
}
function selected(input: ActionContext) { return prepareWaterIntake(input, childId).changes[0].replacement; }
function failure(input: ActionContext, code = Code.PreconditionFailed) {
  expect(() => selected(input)).toThrowError(expect.objectContaining({ name: WaterLifecycleError.name, code }));
}
describe("固定水源取液批次准备", () => {
  it("首次取液按剩余量选量，保存完整来源依赖且保持预算库存设备原值", () => {
    const input = context(), before = structuredClone(input), result = prepareWaterIntake(input, childId), task = result.changes[0].replacement;
    expect(result).toMatchObject({ operation: WaterIntakeOperation.Prepare, device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: fixtureId(43), expected_inventory_version: 1, now_ms: 3000, changes: [{ expected_version: input.task.version }] });
    expect(task.version).toBe(input.task.version + 1); expect(task.value.task_version).toBe(input.task.value.task_version + 1);
    expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1); expect(task.value.updated_at).toBe("1970-01-01T00:00:03.000Z");
    expect(task.value.progress).toMatchObject({ stage: WaterStage.Source, batch_steps: "100", batch_index: 0, delivered_steps: "0", transfer_progress: {
      node_id: childId, stage: TransferStage.Lift, direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: fixtureId(43) },
      selected_steps: "100", confirmed_steps: "0", source_id: fixtureId(43), batch_id: null, calibration_id: fixtureId(71), calibration_version: 1, pending_unit_id: null } });
    expect(task.value.progress?.dependency_versions).toMatchObject({ device_state_version: input.device.value.device_state_version,
      resource_versions: { SYRINGE: input.device.value.resources.SYRINGE.resource_version }, valve_version: input.device.value.liquid_path.valve.valve_version,
      liquid_path_version: input.device.value.liquid_path.version, sources: [{ source_id: fixtureId(43), batch_id: null, source_version: 1, inventory_id: fixtureId(43), inventory_version: 1 }] });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
    expect(Object.isFrozen(result.changes[0].replacement.value.progress?.dependency_versions.sources)).toBe(true);
  });
  it("后续批次保留累计已送和预算，下标只增加一次", () => {
    const input = context(100, 40), task = selected(input);
    expect(task.value.progress).toMatchObject({ total_steps: "100", delivered_steps: "40", batch_index: 1, batch_steps: "60" });
    expect(task.value.budgets[0]).toMatchObject({ used_steps: "40", reserved_steps: "0" });
    expect(() => selected({ ...input, task })).toThrowError(WaterLifecycleError);
  });
  it("前批确认量不足或定位依赖过期时拒绝新取液批次", () => {
    const input = context(100, 40), before = structuredClone(input), parent = input.task.value.progress;
    if (parent?.action !== ActionType.Water || parent.completed || parent.transfer_progress === null) throw new Error("Previous batch unavailable.");
    failure({ ...input, device: { ...input.device, value: { ...input.device.value, device_state_version: input.device.value.device_state_version + 1 } } });
    failure({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...parent,
      transfer_progress: { ...parent.transfer_progress, confirmed_steps: "39" } } } } }, Code.InvalidState);
    expect(input).toEqual(before);
  });
  it("有理数库存先减去预留再向下取完整脉冲", () => {
    const base = context(), inventories = base.inventories.map(entry => entry.value.source_id === fixtureId(43) && entry.value.knowledge === StateCertainty.Known ? { ...entry, version: 7,
      value: { ...entry.value, remaining: { numerator: "1001", denominator: "3" }, reserved: { numerator: "1", denominator: "2" } } } : entry);
    const task = selected({ ...base, inventories });
    expect(task.value.progress).toMatchObject({ batch_steps: "13", dependency_versions: { sources: [{ inventory_version: 7 }] } });
    expect(inventories.find(entry => entry.entity_id === fixtureId(43))?.value.reserved).toEqual({ numerator: "1", denominator: "2" });
  });
  it("不足 1 脉冲的可信余量仍占用容量", () => {
    const base = volume(context(), "49", "2"), snapshot = base.task.value.snapshot;
    const task = selected({ ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...snapshot,
      actions: { ...snapshot.actions, syringe_capacity_nl: "100" } } } } });
    expect(task.value.progress).toMatchObject({ batch_steps: "3" });
    expect(base.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "49", denominator: "2" });
  });
  it.each(["segment", "positive_stroke", "negative_stroke"])("%s 限制取液量", mode => {
    const base = context(), profile = base.task.value.snapshot.resource_profiles.SYRINGE;
    const selectedProfile = mode === "segment" ? { ...profile, max_delta: 7 }
      : mode === "positive_stroke" ? { ...profile, max_position: 111 } : { ...profile, direction: AxisDirection.Negative, min_position: 87 };
    const task = selected({ ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...base.task.value.snapshot,
      resource_profiles: { ...base.task.value.snapshot.resource_profiles, SYRINGE: selectedProfile } } } } });
    expect(task.value.progress).toMatchObject({ batch_steps: mode === "segment" ? "7" : mode === "positive_stroke" ? "11" : "13" });
  });
  it("库存不足、已预留超量或没有取液行程时拒绝", () => {
    const base = context(), pump = base.device.value.resources.SYRINGE;
    for (const [remaining, reserved] of [["24", "0"], ["100", "101"]]) failure({ ...base, inventories: base.inventories.map(entry => entry.entity_id === fixtureId(43) && entry.value.knowledge === StateCertainty.Known
      ? { ...entry, value: { ...entry.value, remaining: { numerator: remaining!, denominator: "1" }, reserved: { numerator: reserved!, denominator: "1" } } } : entry) });
    if (pump.position.knowledge !== StateCertainty.Known) throw new Error("Known pump unavailable.");
    failure({ ...base, device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources, SYRINGE: { ...pump,
      position: { ...pump.position, value: base.task.value.snapshot.resource_profiles.SYRINGE.max_position } } } } } });
  });
  it("错误批次、未知库存或重复来源库存时拒绝", () => {
    const base = context(), inventory = base.inventories.find(entry => entry.entity_id === fixtureId(43))!;
    failure({ ...base, inventories: base.inventories.map(entry => entry === inventory ? { ...entry, value: { ...entry.value, batch_id: fixtureId(51) } } : entry) });
    failure({ ...base, inventories: [...base.inventories, { ...inventory, entity_id: fixtureId(2900) }] });
    failure({ ...base, inventories: base.inventories.filter(entry => entry !== inventory) });
    failure({ ...base, inventories: base.inventories.map(entry => entry === inventory ? { ...entry, value: { ...entry.value, knowledge: StateCertainty.Unknown,
      remaining: null, basis: null, unknown_reason: InventoryUnknownReason.RecoveryRequired, candidate: null } } : entry) });
  });
  it("已有可排余量、预算占用或错误节点身份时拒绝", () => {
    const base = context(); failure(volume(base, "25"));
    failure({ ...base, task: { ...base.task, value: { ...base.task.value, budgets: base.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) } } }, Code.InvalidState);
    for (const id of ["invalid", base.task.value.progress!.node_id]) expect(() => prepareWaterIntake(base, id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
});
