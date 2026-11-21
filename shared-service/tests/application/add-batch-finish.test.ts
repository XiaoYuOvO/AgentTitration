import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareAddBatchFinish } from "../../src/application/tasks/transfer/add-batch-finish.js";
import { prepareAddBatchFinishCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { AddIntakeErrorCode as Code } from "../../src/application/tasks/transfer/add-intake-context.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddBatchFinishContext as fixture } from "../fixtures/add-batch-finish.js";

type Input = ReturnType<typeof fixture>;
function rehash(input: Input) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  expect(Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"))).toBe(true);
}
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Add || value.completed || !value.transfer_progress) throw new Error("Completed batch required."); return value; }
function action(input: Input) { const value = input.task.value.plan.move_list[0]; if (value?.action !== ActionType.Add) throw new Error("Add required."); return value; }
describe("添加首次排液批次收尾候选", () => {
  it("按固定动作次数进入后置清洗，保留已用预算及完整来源依赖", () => {
    const input = fixture(), before = structuredClone(input), result = prepareAddBatchFinish(input, fixtureId(7401)), task = result.changes[0].replacement;
    expect(result.changes).toHaveLength(1); expect(result).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version });
    expect(task.value).toMatchObject({ progress: { stage: AddStage.PostClean, completed: false, delivered_steps: "100", batch_steps: "0", batch_index: 0, transfer_progress: null,
      clean_progress: { strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: 2, waste_id: input.task.value.snapshot.actions.post_clean.waste_id, node_id: fixtureId(7401), deadline_at: null, pending_unit_id: null } } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
    expect(task.value.progress?.node_index).toBe(parent(input).node_index + 1); expect(task.version).toBe(input.task.version + 1);
    expect(task.value.task_version).toBe(input.task.value.task_version + 1); expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("使用独立后置废液位，并拒绝无法解析的固定废液位", () => {
    const input = structuredClone(fixture()), snapshot = input.task.value.snapshot, original = snapshot.layout.waste_positions[0]!;
    expect(Reflect.set(snapshot.layout, "waste_positions", [...snapshot.layout.waste_positions, { ...original, waste_id: fixtureId(7410), x: 7.4 }])).toBe(true);
    expect(Reflect.set(snapshot.actions.post_clean, "waste_id", fixtureId(7410))).toBe(true); rehash(input);
    const candidate = prepareAddBatchFinish(input, fixtureId(7401)), progress = candidate.changes[0].replacement.value.progress;
    expect(snapshot.actions.pre_clean.waste_id).toBe(original.waste_id); expect(snapshot.actions.standalone_clean.waste_id).toBe(original.waste_id);
    expect(progress?.action === ActionType.Add && !progress.completed && progress.clean_progress?.waste_id).toBe(fixtureId(7410));
    expect(Reflect.set(snapshot.actions.post_clean, "waste_id", fixtureId(7499))).toBe(true); rehash(input);
    expect(() => prepareAddBatchFinish(input, fixtureId(7401))).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
  });
  it("零后清洗进入空 PostClean，节点须为空", () => {
    const input = structuredClone(fixture()); expect(Reflect.set(action(input), "post_clean_count", 0)).toBe(true);
    expect(prepareAddBatchFinish(input, null).changes[0].replacement.value.progress).toMatchObject({ stage: AddStage.PostClean, completed: false, clean_progress: null, transfer_progress: null });
    expect(() => prepareAddBatchFinish(input, fixtureId(7401))).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
  it("已送量不足总量时推进下一来源批次，不建立后置清洗", () => {
    const input = structuredClone(fixture()); Reflect.set(action(input), "volume_ml", action(input).volume_ml * 2); Reflect.set(parent(input), "total_steps", "200");
    Reflect.set(input.task.value.budgets[0]!, "budget_nl", (BigInt(input.task.value.budgets[0]!.budget_nl) * 2n).toString());
    const task = prepareAddBatchFinish(input, null).changes[0].replacement;
    expect(task.value.progress).toMatchObject({ stage: AddStage.Source, completed: false, total_steps: "200", delivered_steps: "100", batch_index: 1, batch_steps: "0", transfer_progress: null, clean_progress: null });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.dependency_versions).toEqual(parent(input).dependency_versions);
  });
  it("非 Done、已送量及预算失配拒绝，设备和内容不足拒绝", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.LiftAfter),
      (input: Input) => Reflect.set(parent(input), "delivered_steps", "99"), (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99")]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => prepareAddBatchFinish(input, fixtureId(7401))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 0),
      (input: Input) => Reflect.set(input.device.value.resources.Y.position, "value", 0),
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      ...([DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const).flatMap(axis => [(input: Input) => Reflect.set(input.device.value.resources[axis].stopped, "value", false),
        (input: Input) => Reflect.set(input.device.value.resources[axis].reference, "value", ReferenceKind.None)]),
      (input: Input) => Reflect.set(input.device.value.armed, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => prepareAddBatchFinish(input, fixtureId(7401))).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("父子和清洗节点须匹配，输入副本不能改变冻结候选", () => {
    const input = structuredClone(fixture()), progress = parent(input), identity = { commit_id: fixtureId(7402), operation_id: fixtureId(7403),
      parent_node_id: progress.node_id, transfer_node_id: progress.transfer_progress!.node_id, clean_node_id: fixtureId(7401), correlation: {} };
    for (const clean_node_id of [null, progress.node_id, progress.transfer_progress!.node_id]) expect(() => prepareAddBatchFinish(input, clean_node_id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    expect(() => prepareAddBatchFinishCommit(input, { ...identity, transfer_node_id: fixtureId(7499) })).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    const candidate = prepareAddBatchFinishCommit(input, identity), before = structuredClone(candidate); expect(Reflect.set(input.task.value.budgets[0]!, "used_steps", "99")).toBe(true);
    expect(candidate).toEqual(before); expect(input.task.value.budgets[0]!.used_steps).toBe("99");
    expect(() => prepareAddBatchFinish({ ...fixture(), now_ms: 1.5 }, fixtureId(7401))).toThrow();
  });
});
