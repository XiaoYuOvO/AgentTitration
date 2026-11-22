import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { InventoryUnknownReason } from "../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/core/index.js";
import { DropwiseIntakeContext } from "../../src/application/tasks/transfer/dropwise-intake-context.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code } from "../../src/application/actions/dropwise/index.js";
import { prepareDropwiseIntake, DropwiseIntakeOperation } from "../../src/application/tasks/transfer/dropwise-intake-preparation.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakeInput as fixture } from "../fixtures/dropwise-intake.js";

const child = fixtureId(6200);
function parent(input: ActionContext) {
  const progress = input.task.value.progress; if (progress?.action !== ActionType.Dropwise || progress.completed) throw new Error("Active dropwise required."); return progress;
}
function inventory(input: ActionContext) {
  const result = input.inventories.find(value => value.entity_id === fixtureId(41));
  if (!result || result.value.knowledge !== StateCertainty.Known) throw new Error("Known grid inventory required."); return result;
}
function selected(input: ActionContext) { return prepareDropwiseIntake(input, child).changes[0].replacement.value.progress; }
function failure(input: ActionContext, code = Code.PreconditionFailed) {
  expect(() => prepareDropwiseIntake(input, child)).toThrowError(expect.objectContaining({ name: DropwiseIntakeError.name, code }));
}
describe("滴加来源批次准备", () => {
  it("真实检查交接后按整动作23脉冲补取，首份2和预算保持原值", () => {
    const input = fixture(), before = structuredClone(input), previous = parent(input), result = prepareDropwiseIntake(input, child), task = result.changes[0].replacement;
    expect(result).toMatchObject({ operation: DropwiseIntakeOperation.Prepare, device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: fixtureId(41), expected_inventory_version: 1, now_ms: input.now_ms });
    expect(result.changes).toHaveLength(1); expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
    expect(task).toMatchObject({ version: input.task.version + 1, value: { task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
      updated_at: new Date(input.now_ms).toISOString(), budgets: input.task.value.budgets, inflight_unit: null,
      progress: { stage: DropwiseStage.Source, node_index: previous.node_index + 1, total_steps: "23", delivered_steps: "0", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", batch_index: 0,
        transfer_progress: { node_id: child, stage: TransferStage.Lift, direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: fixtureId(41) },
          selected_steps: "23", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), calibration_id: fixtureId(71), calibration_version: 1, pending_unit_id: null } } } });
    expect(task.value.progress?.dependency_versions.sources).toEqual([{ source_id: fixtureId(41), batch_id: fixtureId(51), source_version: 1, inventory_id: fixtureId(41), inventory_version: 1 }]);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress?.dependency_versions.sources)).toBe(true);
  });
  it("容量分批并保留不足一脉冲的同来源分数内容", () => {
    const empty = structuredClone(fixture()), fraction = structuredClone(fixture("1", "2"));
    Reflect.set(empty.task.value.snapshot.actions, "syringe_capacity_nl", "100"); Reflect.set(fraction.task.value.snapshot.actions, "syringe_capacity_nl", "100");
    expect(selected(empty)).toMatchObject({ portion_steps: "2", transfer_progress: { selected_steps: "4" } });
    const before = structuredClone(fraction);
    expect(selected(fraction)).toMatchObject({ portion_steps: "2", transfer_progress: { selected_steps: "3" } }); expect(fraction).toEqual(before);
  });
  it("库存先扣预留并向下取整，清洗库存不参与补取量", () => {
    const input = structuredClone(fixture()), stock = inventory(input);
    Reflect.set(stock, "version", 7); Reflect.set(stock.value, "remaining", { numerator: "1001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "2" });
    expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "13" }, dependency_versions: { sources: [{ inventory_version: 7 }] } });
    Reflect.set(stock.value, "remaining", { numerator: "24", denominator: "1" }); failure(input);
  });
  it("方向剩余行程限制补取量", () => {
    const input = structuredClone(fixture()), pump = input.device.value.resources.SYRINGE, profile = input.task.value.snapshot.resource_profiles.SYRINGE;
    Reflect.set(pump.position, "value", profile.max_position - 7); expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "7" } });
    Reflect.set(pump.position, "value", profile.max_position); failure(input);
  });
  it("第四份中途补液保持份下标、已送量和批次，使用整动作剩余16脉冲", () => {
    const input = structuredClone(fixture()), progress = parent(input);
    Reflect.set(progress, "portion_index", 3); Reflect.set(progress, "portion_steps", "3"); Reflect.set(progress, "portion_delivered_steps", "1");
    Reflect.set(progress, "delivered_steps", "7"); Reflect.set(progress, "batch_index", 2); Reflect.set(input.task.value.budgets[0]!, "used_steps", "7");
    expect(selected(input)).toMatchObject({ portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2, transfer_progress: { selected_steps: "16" } });
  });
  it("份量、累计量和预算不一致在选量前拒绝", () => {
    for (const patch of [{ total_steps: "24" }, { portion_index: 1 }, { portion_steps: "3" }, { portion_delivered_steps: "1" }, { delivered_steps: "1" }, { portion_delivered_steps: "2", delivered_steps: "2" }]) {
      const input = structuredClone(fixture()); Object.assign(parent(input), patch); failure(input, Code.InvalidState);
    }
    for (const patch of [{ reserved_steps: "1" }, { used_steps: "1" }, { budget_nl: "1" }]) {
      const input = structuredClone(fixture()); Object.assign(input.task.value.budgets[0]!, patch); failure(input, Code.InvalidState);
    }
  });
  it("旧物理依赖、未知停止或内容，以及异来源余液拒绝", () => {
    const edits = [(input: ActionContext) => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", createActionContext().device.value.resources.SYRINGE.stopped),
      (input: ActionContext) => Reflect.set(input.device.value, "liquid_path", createActionContext().device.value.liquid_path),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42))];
    for (const edit of edits) { const input = structuredClone(fixture("1", "2")); edit(input); failure(input); }
    const whole = structuredClone(fixture("1", "2")); Reflect.set(whole.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" }); failure(whole);
  });
  it("库存批次、唯一性与已知状态不符时拒绝", () => {
    const input = fixture(), stock = inventory(input);
    failure({ ...input, inventories: [...input.inventories, stock] });
    failure({ ...input, inventories: input.inventories.map(value => value === stock ? { ...stock, value: { ...stock.value, batch_id: fixtureId(52) } } : value) });
    failure({ ...input, inventories: input.inventories.map(value => value === stock ? { ...stock, value: { ...stock.value, knowledge: StateCertainty.Unknown,
      remaining: null, basis: null, unknown_reason: InventoryUnknownReason.RecoveryRequired, candidate: null } } : value) });
  });
  it("同格位停用来源不干扰选量，来源深度越界拒绝", () => {
    const input = structuredClone(fixture()), source = input.task.value.snapshot.sources.find(value => value.source_id === fixtureId(41));
    if (!source) throw new Error("Source required.");
    Reflect.set(input.task.value.snapshot, "sources", [...input.task.value.snapshot.sources, { ...source, source_id: fixtureId(6201), active: false }]);
    expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "23" } });
    const action = input.task.value.plan.move_list[0]; if (action?.action !== ActionType.Dropwise) throw new Error("Dropwise required.");
    Reflect.set(action, "source", { ...action.source, depth_z: 9999 }); failure(input);
  });
  it("已有传输、错误节点及倒退时间拒绝，上下文隔离调用方修改", () => {
    const input = structuredClone(fixture()), prepared = prepareDropwiseIntake(input, child), captured = DropwiseIntakeContext.create(input);
    failure({ ...input, task: prepared.changes[0].replacement }, Code.InvalidState);
    for (const id of ["invalid", parent(input).node_id]) expect(() => prepareDropwiseIntake(input, id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    failure({ ...input, now_ms: input.now_ms - 1 }, Code.InvalidState);
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" }); Reflect.set(input.device.value, "unresolved_effects", [fixtureId(6202)]);
    expect(captured.selected_steps).toBe(23n); expect(captured.device.value.unresolved_effects).toEqual([]);
    expect(captured.inventory.value.remaining.numerator).not.toBe("0"); expect(Object.isFrozen(captured.inventory.value)).toBe(true);
  });
});
