import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/core/index.js";
import { DropwiseIntakeErrorCode as Code } from "../../src/application/actions/dropwise/index.js";
import { DropwiseTargetContext, prepareDropwiseTarget } from "../../src/application/tasks/transfer/dropwise/index.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDirectTargetInput as direct, createDropwiseTargetInput as intake } from "../fixtures/dropwise-target.js";

const node = fixtureId(6900);
function parent(input: Pick<ActionContext, "task">) { const value = input.task.value.progress;
  if (value?.action !== ActionType.Dropwise || value.completed) throw new Error("Dropwise required."); return value; }
function selected(input: Parameters<typeof prepareDropwiseTarget>[0]) { return prepareDropwiseTarget(input, node).changes[0].replacement; }
function rehash(input: ActionContext) { const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex")); }
function fail(input: Parameters<typeof prepareDropwiseTarget>[0], code = Code.PreconditionFailed) { expect(() => selected(input)).toThrowError(expect.objectContaining({ code })); }
describe("滴加目标份内排液准备", () => {
  it("按快照放行横移高度边界并拒绝越界一步", () => {
    const input = structuredClone(intake()), snapshot = input.task.value.snapshot;
    Reflect.set(snapshot, "z_geometry", { bottom_tip_mm: null, lateral_max_steps: 155000 });
    rehash(input);
    Reflect.set(input.device.value.resources.Z.position, "value", 155000);
    expect(selected(input).value.progress).toMatchObject({ stage: DropwiseStage.Target });
    Reflect.set(input.device.value.resources.Z.position, "value", 155001);
    fail(input);
  });
  it("首次检查直接Target可从非零Z开始，23脉冲内容只预留首份2脉冲", () => {
    const input = direct(); Reflect.set(input.device.value.resources.Z.position, "value", 12);
    const before = structuredClone(input), original = parent(input), result = prepareDropwiseTarget(input, node), task = result.changes[0].replacement;
    expect(original).toMatchObject({ stage: DropwiseStage.Target, transfer_progress: null });
    expect(result).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms }); expect(result.changes).toHaveLength(1);
    expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
    expect(task.value.progress).toMatchObject({ stage: DropwiseStage.Target, portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0,
      transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
        selected_steps: "2", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), node_id: node, pending_unit_id: null } });
    expect(task.value.budgets).toEqual(input.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "2" })));
    expect(task.value.progress?.dependency_versions).toEqual(original.dependency_versions); expect(task.version).toBe(input.task.version + 1);
    expect(task.value.task_version).toBe(input.task.value.task_version + 1); expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1);
    expect(task.value.progress!.node_index).toBe(original.node_index + 1); expect(task.value.updated_at).toBe(new Date(input.now_ms).toISOString());
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.budgets)).toBe(true);
  });
  it.each([false, true])("实际取液及安全抬针Done后仍只预留首份，库存依据保留（分数=%s）", fraction => {
    const input = intake(fraction), before = structuredClone(input), original = parent(input), task = selected(input);
    expect(original).toMatchObject({ stage: DropwiseStage.Aspirate, transfer_progress: { stage: TransferStage.Done, confirmed_steps: "23" } });
    expect(task.value.progress).toMatchObject({ stage: DropwiseStage.Target, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", transfer_progress: { selected_steps: "2", confirmed_steps: "0" } });
    expect(task.value.progress?.dependency_versions).toEqual(original.dependency_versions); expect(original.dependency_versions.sources).toHaveLength(1);
    expect(task.value.budgets[0]!).toMatchObject({ used_steps: "0", reserved_steps: "2" }); expect(input).toEqual(before);
  });
  it("内容不足一份时仅排完整脉冲，分数不向上取整", () => {
    const input = direct("99", "2"); expect(selected(input).value.budgets[0]!.reserved_steps).toBe("1");
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "198", denominator: "4" });
    expect(selected(input).value.budgets[0]!.reserved_steps).toBe("1");
  });
  it("第四份已送1脉冲时只预留当前份剩余2，保留份下标、批次和累计预算", () => {
    const input = direct(), progress = parent(input);
    Object.assign(progress, { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Reflect.set(input.task.value.budgets[0]!, "used_steps", "7"); const task = selected(input);
    expect(task.value.progress).toMatchObject({ portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2, transfer_progress: { selected_steps: "2" } });
    expect(task.value.budgets[0]!).toMatchObject({ used_steps: "7", reserved_steps: "2" });
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("排液方向%s按返回行程和单段限制份内量", direction => {
    const input = direct(), profile = input.task.value.snapshot.resource_profiles.SYRINGE, pump = input.device.value.resources.SYRINGE;
    Reflect.set(profile, "direction", direction); rehash(input);
    Reflect.set(pump.position, "value", direction === AxisDirection.Positive ? profile.min_position + 1 : profile.max_position - 1);
    expect(selected(input).value.budgets[0]!.reserved_steps).toBe("1");
    Reflect.set(pump.position, "value", direction === AxisDirection.Positive ? profile.min_position : profile.max_position); fail(input);
    Reflect.set(pump.position, "value", 100); Reflect.set(profile, "max_delta", 1); rehash(input);
    expect(selected(input).value.budgets[0]!.reserved_steps).toBe("1");
  });
  it("无完整脉冲、异来源/批次、容量及旧依赖拒绝", () => {
    for (const edit of [(input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "2" }),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(52)),
      (input: ActionContext) => Reflect.set(input.task.value.snapshot.actions, "syringe_capacity_nl", "575"),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = direct(); edit(input); fail(input);
    }
  });
  it("针筒未知、未停止、无参考和阀版本缺失拒绝", () => {
    const unknown = createActionContext();
    for (const edit of [(input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE, "position", unknown.device.value.resources.SYRINGE.position),
      (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      (input: ActionContext) => Reflect.set(input.device.value.resources.SYRINGE, "reference", unknown.device.value.resources.SYRINGE.reference),
      (input: ActionContext) => Reflect.set(input.device.value.liquid_path.valve, "valve_version", null)]) { const input = direct(); edit(input); fail(input); }
  });
  it("取液未Done或未在安全高度拒绝，已有目标传输不重复准备", () => {
    const early = intake(); Reflect.set(parent(early).transfer_progress!, "stage", TransferStage.PostLift); fail(early, Code.InvalidState);
    const unsafe = intake(); Reflect.set(unsafe.device.value.resources.Z.position, "value", 1); fail(unsafe);
    for (const numerator of ["574", "600"]) {
      const mismatch = intake(); Reflect.set(mismatch.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator, denominator: "1" }); fail(mismatch);
    }
    const input = direct(), task = selected(input); fail({ ...input, task }, Code.InvalidState);
    Reflect.set(parent(input), "stage", DropwiseStage.Source); fail(input, Code.InvalidState);
  });
  it("固定份和预算失配、节点复用、倒退时间拒绝", () => {
    for (const patch of [{ portion_steps: "3" }, { portion_delivered_steps: "1" }, { delivered_steps: "1" }]) { const input = direct(); Object.assign(parent(input), patch); fail(input, Code.InvalidState); }
    for (const patch of [{ used_steps: "1" }, { reserved_steps: "1" }, { budget_nl: "600" }]) { const input = direct(); Object.assign(input.task.value.budgets[0]!, patch); fail(input, Code.InvalidState); }
    const input = intake(); for (const id of ["invalid", parent(input).node_id, parent(input).transfer_progress!.node_id])
      expect(() => prepareDropwiseTarget(input, id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    fail({ ...input, now_ms: Date.parse(input.task.value.updated_at) - 1 }, Code.InvalidState);
  });
  it("同格位停用来源不干扰准备，候选与上下文隔离输入变化", () => {
    const input = direct(), source = input.task.value.snapshot.sources.find(value => value.source_id === fixtureId(41)); if (!source) throw new Error("Source required.");
    Reflect.set(input.task.value.snapshot, "sources", [...input.task.value.snapshot.sources, { ...source, source_id: fixtureId(6901), active: false }]);
    const context = DropwiseTargetContext.create(input), task = selected(input);
    Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"); Reflect.set(input.device.value.resources.SYRINGE.position, "value", 0);
    expect(task.value.budgets[0]!.reserved_steps).toBe("2"); expect(context.selected_steps).toBe(2n); expect(context.device.value.resources.SYRINGE.position.value).toBe(100);
    expect(context.device.value.liquid_path.knowledge).toBe(StateCertainty.Known);
  });
});
