import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { InventoryUnknownReason } from "../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { RefillStage } from "../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakeContext, TitrationIntakeError, TitrationIntakeErrorCode as Code } from "../../src/application/tasks/titration/titration-intake-context.js";
import { prepareTitrationIntake, TitrationIntakeOperation } from "../../src/application/tasks/titration/titration-intake-preparation.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakeAcceptedInput, createTitrationIntakeInput as fixture, createTitrationIntakeStore } from "../fixtures/titration-intake.js";

const child = fixtureId(6300);
function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed) throw new Error("Active titration required.");
  return progress;
}
function inventory(input: ActionContext) {
  const result = input.inventories.find(value => value.entity_id === fixtureId(41));
  if (!result || result.value.knowledge !== StateCertainty.Known) throw new Error("Known grid inventory required.");
  return result;
}
function selected(input: ActionContext) { return prepareTitrationIntake(input, child).changes[0].replacement.value.progress; }
function failure(input: ActionContext, code = Code.PreconditionFailed) {
  expect(() => prepareTitrationIntake(input, child)).toThrowError(expect.objectContaining({ name: TitrationIntakeError.name, code }));
}

describe("滴定首次来源准备", () => {
  it("真实Inspect交接后尽量取满200000脉冲，大于575nL目标预算且保留父状态", async () => {
    const input = await fixture(), before = structuredClone(input), previous = parent(input), result = prepareTitrationIntake(input, child), task = result.changes[0].replacement;
    expect(previous).toMatchObject({ stage: TitrationStage.Source, node_index: 1, transfer_progress: null, dependency_versions: { sources: [] } });
    expect(previous.dependency_versions).toEqual(intakeDependencyVersions(input.device, []));
    expect(result).toMatchObject({ operation: TitrationIntakeOperation.Prepare, device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: fixtureId(41), expected_inventory_version: 1, now_ms: input.now_ms });
    expect(result.changes).toHaveLength(1); expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
    expect(task).toMatchObject({ version: input.task.version + 1, value: { task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
      updated_at: new Date(input.now_ms).toISOString(), inflight_unit: null } });
    const expected = { ...previous, node_index: 2, dependency_versions: intakeDependencyVersions(input.device, [{ source_id: fixtureId(41), batch_id: fixtureId(51),
      source_version: 1, inventory_id: fixtureId(41), inventory_version: 1 }]), transfer_progress: { node_id: child, stage: TransferStage.Lift,
      direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: fixtureId(41) }, selected_steps: "200000", confirmed_steps: "0",
      source_id: fixtureId(41), batch_id: fixtureId(51), calibration_id: fixtureId(71), calibration_version: 1, pending_unit_id: null } };
    expect(task.value.progress).toEqual(expected); expect(task.value.budgets).toEqual(input.task.value.budgets);
    expect(task.value.acceptance_resources).toEqual(input.task.value.acceptance_resources); expect(task.value.snapshot).toEqual(input.task.value.snapshot);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress?.dependency_versions.sources)).toBe(true);
  });

  it("完整容量和分数余液向下取整，不消耗原半纳升余液", async () => {
    const empty = await fixture(), fraction = await fixture("1", "2"), before = structuredClone(fraction);
    expect(selected(empty)).toMatchObject({ transfer_progress: { selected_steps: "200000" } });
    expect(selected(fraction)).toMatchObject({ transfer_progress: { selected_steps: "199999" } }); expect(fraction).toEqual(before);
    const limited = structuredClone(empty); Reflect.set(limited.task.value.snapshot.actions, "syringe_capacity_nl", "100");
    expect(selected(limited)).toMatchObject({ transfer_progress: { selected_steps: "4" } });
  });

  it("初始化前设置库存，扣预留并按标定脉冲向下取整", async () => {
    const accepted = createTitrationIntakeAcceptedInput(), stock = inventory(accepted);
    Reflect.set(stock.value, "remaining", { numerator: "1001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "2" });
    const env = await createTitrationIntakeStore(accepted), input = env.current(), before = structuredClone(input);
    expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "13" }, dependency_versions: { sources: [{ inventory_version: stock.version }] } });
    expect(input).toEqual(before); expect(env.writer.readInventory(stock.entity_id)).toEqual(before.inventories.find(value => value.entity_id === stock.entity_id));
  });

  it("方向剩余行程与单段上限限制吸液，无可执行脉冲时拒绝", async () => {
    const input = await fixture(), pump = input.device.value.resources.SYRINGE, profile = input.task.value.snapshot.resource_profiles.SYRINGE;
    Reflect.set(pump.position, "value", profile.max_position - 7); expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "7" } });
    Reflect.set(profile, "max_delta", 3); expect(selected(input)).toMatchObject({ transfer_progress: { selected_steps: "3" } });
    Reflect.set(pump.position, "value", profile.max_position); failure(input);
  });

  it("上下文及候选冻结隔离，临时Inspect投影不替换真实Source", async () => {
    const input = await fixture(), before = structuredClone(input), fixed = ValidatedTaskDefinition.create(input.task);
    if (!fixed) throw new Error("Fixed titration required.");
    const captured = TitrationIntakeContext.create(input, fixed), prepared = prepareTitrationIntake(input, child);
    expect(captured.definition).toBe(fixed); expect(captured.actionProgress).toEqual(parent(before)); expect(captured.task.value.progress).toEqual(parent(before));
    expect(captured.selected_steps).toBe(200000n); expect(captured.now_ms).toBe(input.now_ms); expect(captured.timestamp).toBe(new Date(input.now_ms).toISOString());
    expect(captured.source.source_id).toBe(fixtureId(41)); expect(captured.dependencies()).toEqual(prepared.changes[0].replacement.value.progress?.dependency_versions);
    Reflect.set(inventory(input).value, "remaining", { numerator: "0", denominator: "1" }); Reflect.set(input.device.value, "unresolved_effects", [fixtureId(6301)]);
    Reflect.set(parent(input), "vision_session_id", fixtureId(6302));
    expect(captured.device).toEqual(before.device); expect(captured.inventory).toEqual(inventory(before)); expect(captured.actionProgress).toEqual(parent(before));
    for (const value of [captured, captured.task.value, captured.device.value, captured.inventory.value, captured.actionProgress, captured.target,
      prepared, prepared.changes[0].replacement.value.progress]) expect(Object.isFrozen(value)).toBe(true);
  });

  it("非首次Source、已有传输、任务状态与倒退时间拒绝", async () => {
    const base = await fixture(), prepared = prepareTitrationIntake(base, child);
    failure({ ...base, task: prepared.changes[0].replacement }, Code.InvalidState);
    const edits = [(input: ActionContext) => Reflect.set(input.task.value, "status", TaskStatus.Interrupted),
      (input: ActionContext) => Reflect.set(input.task.value, "started_at", null), (input: ActionContext) => Reflect.set(input.task.value, "cancel_intent", true),
      (input: ActionContext) => Reflect.set(parent(input), "stage", TitrationStage.Refill), (input: ActionContext) => Reflect.set(parent(input), "node_index", 2),
      (input: ActionContext) => Reflect.set(parent(input), "refill_stage", RefillStage.Source), (input: ActionContext) => Reflect.set(parent(input), "dose_epoch", fixtureId(6303))];
    for (const edit of edits) { const input = structuredClone(base); edit(input); failure(input, Code.InvalidState); }
    failure({ ...base, now_ms: base.now_ms - 1 }, Code.InvalidState);
  });

  it("进度预算、修订、会话及固定项目资源前置检查复用原检查规则", async () => {
    const base = await fixture();
    for (const patch of [{ budget_nl: "576" }, { used_steps: "1" }, { reserved_steps: "1" }, { plan_revision: 2 }, { vision_session_id: "invalid" }]) {
      const input = structuredClone(base); Object.assign(parent(input), patch); failure(input, Code.InvalidState);
    }
    for (const patch of [{ used_steps: "1" }, { reserved_steps: "1" }, { budget_nl: "576" }]) {
      const input = structuredClone(base); Object.assign(input.task.value.budgets[0]!, patch); failure(input, Code.InvalidState);
    }
    const missing = structuredClone(base); Reflect.deleteProperty(missing.task.value, "acceptance_resources"); failure(missing, Code.InvalidState);
    const project = structuredClone(base), action = project.task.value.plan.move_list[0]!;
    Reflect.set(action, "vision_project_version", 2); failure(project, Code.InvalidState);
  });

  it("首来源依赖必须为空，设备依赖精确匹配本次版本", async () => {
    const base = await fixture(), edits = [(input: ActionContext) => Reflect.set(input.device.value, "device_state_version", input.device.value.device_state_version + 1),
      (input: ActionContext) => Reflect.set(parent(input).dependency_versions.resource_versions, "SYRINGE", 999),
      (input: ActionContext) => Reflect.set(parent(input).dependency_versions, "valve_version", null),
      (input: ActionContext) => Reflect.set(parent(input).dependency_versions, "sources", [{ source_id: fixtureId(41), batch_id: fixtureId(51), source_version: 1, inventory_id: fixtureId(41), inventory_version: 1 }]),
      (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", createActionContext().device.value.resources.SYRINGE.stopped)];
    for (const edit of edits) { const input = structuredClone(base); edit(input); failure(input); }
  });

  it("未知液路、异来源或异批余液及完整脉冲拒绝", async () => {
    const base = await fixture("1", "2"), edits = [(input: ActionContext) => Reflect.set(input.device.value, "liquid_path", createActionContext().device.value.liquid_path),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(52)),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" })];
    for (const edit of edits) { const input = structuredClone(base); edit(input); failure(input); }
  });

  it("库存批次、未知、重复及不足和节点身份拒绝", async () => {
    const base = await fixture(), stock = inventory(base);
    failure({ ...base, inventories: [...base.inventories, stock] });
    for (const patch of [{ batch_id: fixtureId(52) }, { remaining: { numerator: "24", denominator: "1" } },
      { knowledge: StateCertainty.Unknown, remaining: null, basis: null, unknown_reason: InventoryUnknownReason.RecoveryRequired, candidate: null }]) {
      const input = structuredClone(base); Object.assign(inventory(input).value, patch); failure(input);
    }
    for (const node of ["invalid", parent(base).node_id]) expect(() => prepareTitrationIntake(base, node)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
});
