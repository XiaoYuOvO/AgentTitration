import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { AddCompletionDraftSchema } from "../../../contracts/src/add-lifecycle-commit.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { completeAddTaskCommit } from "../../src/application/tasks/transfer/add-completion.js";
import { AddIntakeErrorCode as Code } from "../../src/application/tasks/transfer/add-intake-context.js";
import { createAddCompletionContext as fixture, completionIdentity } from "../fixtures/add-completion.js";
import { fixtureId } from "../fixtures/action-context.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Input) { const progress = input.task.value.progress; if (progress?.action !== ActionType.Add || progress.completed) throw new Error("Add required."); return progress; }
function candidate(input: Input) { return completeAddTaskCommit(input, completionIdentity(input)); }
describe("添加父动作完成候选", () => {
  it.each([false, true])("零次或完成清洗 %s 原子结束父动作并保留物理事实", clean => {
    const input = fixture(clean), before = structuredClone(input), draft = candidate(input), task = draft.changes[0].replacement, device = draft.changes[1].replacement;
    expect(createValidator(AddCompletionDraftSchema, true)(draft).valid).toBe(true);
    expect(task.value).toMatchObject({ status: TaskStatus.Succeeded, action_index: 0, finished_at: new Date(input.now_ms).toISOString(), progress: { stage: AddStage.Done, completed: true, delivered_steps: "100" } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.progress?.node_index).toBe(parent(input).node_index + 1);
    expect(task.value.progress?.action === ActionType.Add && task.value.progress.clean_progress).toEqual(parent(input).clean_progress);
    expect(task.value.progress?.dependency_versions.sources).toEqual(parent(input).dependency_versions.sources);
    expect(task.value.progress?.dependency_versions.liquid_path_version).toBe(device.value.liquid_path.version);
    expect(device.value.resources).toEqual(input.device.value.resources); expect(device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(device.value.liquid_path.last_source).toEqual(clean ? null : input.device.value.liquid_path.last_source); expect(device.value.liquid_path.valve).toEqual(input.device.value.liquid_path.valve);
    expect(device.value.liquid_path.invalidated_by).toEqual(clean ? null : input.device.value.liquid_path.invalidated_by);
    expect(device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Add, action_id: parent(input).action_id, event_id: draft.payload.completion_event_id });
    expect(draft.payload.action_result.progress).toEqual(task.value.progress); expect(draft.payload.action_result.evidence_ids).toEqual([draft.payload.completion_event_id]);
    expect(input).toEqual(before); expect(Object.isFrozen(draft.changes[0].replacement.value)).toBe(true);
  });
  it("计划尚有等待时保存动作结果并交接下一动作", () => {
    const input = structuredClone(fixture()); Reflect.set(input.task.value.plan, "move_list", [...input.task.value.plan.move_list, { action: ActionType.Wait, seconds: 1 }]);
    Reflect.set(input.task.value, "action_ids", [...input.task.value.action_ids, fixtureId(8201)]);
    const draft = candidate(input); expect(draft.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
    expect(draft.payload.action_result.progress).toMatchObject({ action: ActionType.Add, stage: AddStage.Done, completed: true, action_index: 0 });
  });
  it("同来源依据更新液路版本，加水完成依据在添加结束时清空", () => {
    const input = structuredClone(fixture()), path = input.device.value.liquid_path, source = parent(input).dependency_versions.sources[0]!;
    Reflect.set(path, "skip_basis", { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, source_id: source.source_id,
      batch_id: source.batch_id, action: ActionType.Add, evidence_ids: path.evidence_ids.slice(0, 1) });
    const first = candidate(input).changes[1].replacement.value.liquid_path;
    expect(first.skip_basis).toEqual({ ...path.skip_basis, liquid_path_version: first.version });
    Reflect.set(path, "skip_basis", { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: path.version, source_id: null, batch_id: null,
      action: ActionType.Water, evidence_ids: path.evidence_ids.slice(0, 1) });
    expect(candidate(input).changes[1].replacement.value.liquid_path.skip_basis).toBeNull();
  });
  it("已送量、预算和未完成清洗拒绝收尾", () => {
    for (const mutate of [(input: Input) => Reflect.set(parent(input), "delivered_steps", "99"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99"),
      (input: Input) => Reflect.set(parent(input).clean_progress!, "stage", CleanStage.LiftAfter),
      (input: Input) => Reflect.set(parent(input).clean_progress!, "cycle_index", 1)]) {
      const input = structuredClone(fixture(true)); mutate(input); expect(() => candidate(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("非空、错误安全位置、两泵停止或版本以及来源失配阻止完成", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!.volume_nl, "numerator", "1"),
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      (input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 0),
      ...([DeviceResource.Syringe, DeviceResource.Water] as const).flatMap(resource => [(input: Input) => Reflect.set(input.device.value.resources[resource].stopped, "value", false),
        (input: Input) => Reflect.set(input.device.value.resources[resource], "resource_version", 999)]),
      (input: Input) => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 999)]) {
      const input = structuredClone(fixture(true)); mutate(input); expect(() => candidate(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
    expect(() => completeAddTaskCommit(fixture(), { ...completionIdentity(fixture()), parent_node_id: fixtureId(8299) })).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
});
