import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { InventoryUnknownReason } from "../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { AddIntakeContext, AddIntakeError, AddIntakeErrorCode as Code } from "../../src/application/tasks/transfer/add-intake-context.js";
import { prepareAddIntake, AddIntakeOperation } from "../../src/application/tasks/transfer/add-intake-preparation.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createAddSourceContext as fixture } from "../fixtures/add-source.js";

const child = fixtureId(6110);
function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed) throw new Error("Active add required."); return progress;
}
function inventory(input: ActionContext) {
  const value = input.inventories.find(entry => entry.entity_id === fixtureId(41));
  if (!value || value.value.knowledge !== StateCertainty.Known) throw new Error("Known grid inventory required."); return value;
}
function selected(input: ActionContext) { return prepareAddIntake(input, child).changes[0].replacement.value.progress; }
function failure(input: ActionContext, code = Code.PreconditionFailed) {
  expect(() => prepareAddIntake(input, child)).toThrowError(expect.objectContaining({ name: AddIntakeError.name, code }));
}
describe("添加首次网格来源批次准备", () => {
  it.each([false, true])("清洗交接 %s 后捕获药品来源及完整依赖，原设备库存预算保持", cleaned => {
    const input = fixture(cleaned), before = structuredClone(input), previous = parent(input), result = prepareAddIntake(input, child), task = result.changes[0].replacement;
    expect(result).toMatchObject({ operation: AddIntakeOperation.Prepare, device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: fixtureId(41), expected_inventory_version: 1, now_ms: 10000 });
    expect(result.changes).toHaveLength(1); expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
    expect(task).toMatchObject({ version: input.task.version + 1, value: { task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
      updated_at: "1970-01-01T00:00:10.000Z", budgets: input.task.value.budgets, inflight_unit: null,
      progress: { stage: AddStage.Source, completed: false, node_index: previous.node_index + 1, delivered_steps: "0", batch_index: 0, batch_steps: "100", clean_progress: null,
        transfer_progress: { node_id: child, stage: TransferStage.Lift, direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: fixtureId(41) },
          selected_steps: "100", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), calibration_id: fixtureId(71), calibration_version: 1, pending_unit_id: null } } } });
    expect(task.value.progress?.dependency_versions.sources).toEqual([{ source_id: fixtureId(41), batch_id: fixtureId(51), source_version: 1, inventory_id: fixtureId(41), inventory_version: 1 }]);
    expect(task.value.progress?.dependency_versions.resource_versions.WATER).toBeUndefined();
    expect(task.value.progress?.dependency_versions.resource_versions.SYRINGE).toBe(input.device.value.resources.SYRINGE.resource_version);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress?.dependency_versions.sources)).toBe(true);
  });
  it("固定添加深度解析网格来源，错误格位和越界深度拒绝", () => {
    const input = fixture(), context = AddIntakeContext.create(input);
    expect(context.target.location).toEqual({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 });
    expect(context.target).toEqual(context.definition.resolvePosition(context.target.location));
    for (const source of [{ x: 99, y: 99, depth_z: 1 }, { x: 0, y: 0, depth_z: 9999 }]) {
      const changed = structuredClone(input); Reflect.set(changed.task.value.plan.move_list[0]!, "source", source); failure(changed);
    }
  });
  it("网格库存先扣预留并向下取完整脉冲，清洗库存不参与本批选量", () => {
    const input = structuredClone(fixture()), stock = inventory(input);
    Reflect.set(stock, "version", 7); Reflect.set(stock.value, "remaining", { numerator: "1001", denominator: "3" });
    Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "2" });
    expect(selected(input)).toMatchObject({ batch_steps: "13", dependency_versions: { sources: [{ inventory_id: stock.entity_id, inventory_version: 7 }] } });
    Reflect.set(stock.value, "remaining", { numerator: "24", denominator: "1" }); failure(input);
  });
  it("当前方向剩余行程限制选量，不预留添加预算", () => {
    const input = structuredClone(fixture()), pump = input.device.value.resources.SYRINGE, profile = input.task.value.snapshot.resource_profiles.SYRINGE;
    Reflect.set(pump.position, "value", profile.max_position - 7);
    expect(selected(input)).toMatchObject({ batch_steps: "7", delivered_steps: "0" }); expect(input.task.value.budgets[0]?.reserved_steps).toBe("0");
    Reflect.set(pump.position, "value", profile.max_position); failure(input);
  });
  it("不足 1 脉冲的余液、未知针筒及旧物理依赖均拒绝", () => {
    const edits = [(input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1000" }),
      (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", createActionContext().device.value.resources.SYRINGE.stopped),
      (input: ActionContext) => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      (input: ActionContext) => Reflect.set(input.device.value.resources.WATER, "resource_version", 999),
      (input: ActionContext) => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 2)];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); failure(input); }
  });
  it("错误批次、重复库存、未知库存及停用网格来源拒绝", () => {
    const input = fixture(), stock = inventory(input);
    failure({ ...input, inventories: input.inventories.map(entry => entry.entity_id === stock.entity_id ? { ...entry, value: { ...entry.value, batch_id: fixtureId(6111) } } : entry) });
    failure({ ...input, inventories: [...input.inventories, stock] });
    failure({ ...input, inventories: input.inventories.map(entry => entry.entity_id === stock.entity_id ? { ...entry, value: { ...entry.value, knowledge: StateCertainty.Unknown,
      remaining: null, basis: null, unknown_reason: InventoryUnknownReason.RecoveryRequired, candidate: null } } : entry) });
    const inactive = structuredClone(input); Reflect.set(inactive.task.value.snapshot.sources.find(source => source.source_id === fixtureId(41))!, "active", false); failure(inactive);
  });
  it("已有传输、预算占用及节点身份错误拒绝，保留原后置次数", () => {
    const input = fixture(), prepared = prepareAddIntake(input, child);
    failure({ ...input, task: prepared.changes[0].replacement }, Code.InvalidState);
    const reserved = structuredClone(input); Reflect.set(reserved.task.value.budgets[0]!, "reserved_steps", "1"); failure(reserved, Code.InvalidState);
    for (const id of ["invalid", parent(input).node_id]) expect(() => prepareAddIntake(input, id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    expect(input.task.value.plan.move_list[0]).toMatchObject({ post_clean_count: 2 });
  });
  it("已捕获的上下文隔离调用方修改", () => {
    const input = structuredClone(fixture()), context = AddIntakeContext.create(input);
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" });
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(6112)]);
    expect(context.selected_steps).toBe(100n); expect(context.device.value.unresolved_effects).toEqual([]);
    expect(context.inventory.value.remaining.numerator).not.toBe("0"); expect(Object.isFrozen(context.inventory.value)).toBe(true);
  });
});
