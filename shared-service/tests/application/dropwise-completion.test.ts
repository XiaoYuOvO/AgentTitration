import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { DropwiseCompletionDraftSchema, DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwiseCompletionContext } from "../../src/application/tasks/transfer/dropwise-completion-context.js";
import { completeDropwiseTaskCommit } from "../../src/application/tasks/transfer/dropwise-completion.js";
import { DropwiseIntakeErrorCode as Code } from "../../src/application/tasks/transfer/dropwise-intake-context.js";
import { fillPlanDefaults } from "../../src/domain/fixed-plan.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseCompletionInput as fixture, completionIdentity } from "../fixtures/dropwise-completion.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";

type Input = ReturnType<typeof fixture>;
function candidate(input: Input) { return completeDropwiseTaskCommit(input, completionIdentity(input)); }
function rejected(mutations: ((input: Input) => unknown)[], code: Code, captured = false) {
  for (const mutate of mutations) {
    const input = fixture("1", "2", captured); mutate(input);
    expect(() => candidate(input)).toThrowError(expect.objectContaining({ code }));
  }
}

describe("滴加父动作完成候选", () => {
  it.each([["0", "1"], ["1", "2"]])("精确余液 %s/%s nl 在最终第9份送满后结束父动作", (numerator, denominator) => {
    const input = fixture(numerator, denominator), before = structuredClone(input), draft = candidate(input), task = draft.changes[0].replacement;
    expect(createValidator(DropwiseCompletionDraftSchema, true)(draft).valid).toBe(true);
    expect(parent(input)).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, portion_index: 9, portion_steps: "3",
      portion_delivered_steps: "3", delivered_steps: "23", total_steps: "23", deadline_at: null, transfer_progress: null, clean_progress: null });
    expect(task.value).toMatchObject({ status: TaskStatus.Succeeded, action_index: 0, finished_at: new Date(input.now_ms).toISOString(),
      progress: { action: ActionType.Dropwise, stage: DropwiseStage.Done, completed: true, portion_index: 9, portion_steps: "3",
        portion_delivered_steps: "3", delivered_steps: "23", total_steps: "23", batch_index: parent(input).batch_index } });
    expect(task.value.progress?.dependency_versions.sources).toEqual([]);
    expect(task.value.budgets).toEqual(input.task.value.budgets);
    expect(task.value.budgets[0]).toMatchObject({ budget_nl: "575", used_steps: "23", reserved_steps: "0" });
    expect(draft.changes[1].replacement.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator, denominator });
    expect(input).toEqual(before);
  });

  it("后续Wait交接保留完整Dropwise结果，未指定清洗次数沿默认零次完成", () => {
    const input = fixture("1", "2"), action = input.task.value.plan.move_list[0]!;
    Reflect.deleteProperty(action, "post_clean_count");
    Reflect.set(input.task.value, "plan", fillPlanDefaults(input.task.value.plan));
    expect(input.task.value.plan.move_list[0]).toMatchObject({ post_clean_count: 0 });
    Reflect.set(input.task.value.plan, "move_list", [...input.task.value.plan.move_list, { action: ActionType.Wait, seconds: 1 }]);
    Reflect.set(input.task.value, "action_ids", [...input.task.value.action_ids, fixtureId(8401)]);
    const draft = candidate(input);
    expect(draft.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
    expect(draft.payload.action_result.progress).toMatchObject({ action: ActionType.Dropwise, action_index: 0, completed: true,
      stage: DropwiseStage.Done, portion_index: 9, portion_delivered_steps: "3", delivered_steps: "23" });
  });

  it("两实体各推进版本，保留分份预算来源与物理事实并记录完成事件及清洗依据", () => {
    const input = fixture("1", "2", true), path = input.device.value.liquid_path, source = parent(input).dependency_versions.sources[0]!;
    expect(source).toBeDefined();
    Reflect.set(path, "skip_basis", { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, source_id: source.source_id,
      batch_id: source.batch_id, action: ActionType.Add, evidence_ids: path.evidence_ids.slice(0, 1) });
    const identity = { ...completionIdentity(input), correlation: { request_id: randomUUID(), unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } };
    const draft = completeDropwiseTaskCommit(input, identity), task = draft.changes[0].replacement, device = draft.changes[1].replacement, after = device.value.liquid_path;
    expect(draft.payload).toMatchObject({ operation: DropwiseLifecycleOperation.Complete, device_id: input.device.entity_id,
      expected_device_version: input.device.version, parent_node_id: parent(input).node_id, now_ms: input.now_ms });
    expect(draft.changes).toHaveLength(2); expect(draft.changes.map(change => change.expected_version)).toEqual([input.task.version, input.device.version]);
    expect(task.version).toBe(input.task.version + 1); expect(task.value.task_version).toBe(input.task.value.task_version + 1);
    expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1); expect(task.value.progress?.node_index).toBe(parent(input).node_index + 1);
    expect(device.version).toBe(input.device.version + 1); expect(device.value.device_state_version).toBe(input.device.value.device_state_version + 1);
    expect(after.version).toBe(path.version + 1); expect(device.value.resources).toEqual(input.device.value.resources);
    for (const key of ["syringe_contents", "last_source", "invalidated_by", "valve"] as const) expect(after[key]).toEqual(path[key]);
    expect(after.last_completed_action).toEqual({ action: ActionType.Dropwise, action_id: parent(input).action_id, event_id: identity.completion_event_id });
    expect(after.evidence_ids).toEqual([...new Set([...path.evidence_ids, identity.completion_event_id])]);
    expect(after.skip_basis).toEqual({ ...path.skip_basis, liquid_path_version: after.version });
    expect(task.value.budgets).toEqual(input.task.value.budgets);
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, parent(input).dependency_versions.sources));
    expect(draft.payload.action_result).toMatchObject({ completed_at: new Date(input.now_ms).toISOString(), progress: task.value.progress, evidence_ids: [identity.completion_event_id] });
    expect(draft.input_event_ids).toEqual([]); expect(draft.settlement_keys).toEqual([]);
    for (const field of ["unit_id", "communication_generation", "pico_request_id", "member_index"]) expect(draft.correlation).not.toHaveProperty(field);
    Reflect.set(path, "skip_basis", { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: path.version,
      source_id: null, batch_id: null, action: ActionType.Water, evidence_ids: path.evidence_ids.slice(0, 1) });
    expect(candidate(input).changes[1].replacement.value.liquid_path.skip_basis).toBeNull();
  });

  it("末份、两层计量、固定总量与唯一预算不一致拒绝完成", () => {
    rejected([
      input => Reflect.set(parent(input), "portion_index", 8),
      input => Reflect.set(parent(input), "portion_steps", "2"),
      input => Reflect.set(parent(input), "portion_delivered_steps", "2"),
      input => Reflect.set(parent(input), "delivered_steps", "22"),
      input => Reflect.set(parent(input), "total_steps", "24"),
      input => Reflect.set(parent(input), "batch_index", 23),
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      input => Reflect.set(input.task.value.budgets[0]!, "budget_nl", "574"),
      input => Reflect.set(input.task.value.budgets[0]!, "calibration_version", 999),
      input => Reflect.set(input.task.value, "budgets", [...input.task.value.budgets, input.task.value.budgets[0]!]),
      input => {
        Reflect.set(input.task.value.plan.move_list[0]!, "volume_ml", 0.000225);
        Object.assign(parent(input), { total_steps: "9", delivered_steps: "9", portion_steps: "1", portion_delivered_steps: "1" });
        Object.assign(input.task.value.budgets[0]!, { budget_nl: "225", used_steps: "9" });
      },
    ], Code.InvalidState);
  });

  it("来源批次、内容、依赖和安全位置不足拒绝完成", () => {
    rejected([
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(8490)),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(8491)),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "999999999", denominator: "1" }),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      input => Reflect.set(input.device.value.resources.X.position, "value", 999),
      input => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      input => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999),
      input => Reflect.set(parent(input).dependency_versions, "liquid_path_version", 999),
      input => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 999),
    ], Code.PreconditionFailed, true);
  });

  it("当前身份、阶段和时间拒绝，入口身份使用InvalidIdentity", () => {
    rejected([
      input => Reflect.set(parent(input), "action_id", fixtureId(8492)),
      input => Reflect.set(parent(input), "action_index", 1),
      input => Reflect.set(parent(input), "stage", DropwiseStage.Interval),
      input => Reflect.set(parent(input), "deadline_at", new Date(input.now_ms).toISOString()),
      input => Reflect.set(input, "now_ms", Date.parse(input.task.value.updated_at) - 1),
      input => Reflect.set(input, "now_ms", input.now_ms + 0.5),
      input => Reflect.set(input.task.value, "created_at", new Date(Date.parse(input.task.value.started_at!) + 1).toISOString()),
    ], Code.InvalidState);
    const input = fixture(), identity = completionIdentity(input);
    for (const invalid of [{ ...identity, parent_node_id: fixtureId(8493) }, { ...identity, completion_event_id: "invalid" }])
      expect(() => completeDropwiseTaskCommit(input, invalid)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });

  it("正次数缺少清洗Done时拒绝完成", () => {
    const input = fixture(); Reflect.set(input.task.value.plan.move_list[0]!, "post_clean_count", 1);
    expect(() => candidate(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });

  it("受控上下文复用固定定义并深复制冻结捕获和候选", () => {
    const input = fixture("1", "2", true), fixed = ValidatedTaskDefinition.create(input.task);
    if (!fixed) throw new Error("Fixed definition required.");
    const context = DropwiseCompletionContext.create(input, fixed), identity = completionIdentity(input), draft = completeDropwiseTaskCommit(input, identity);
    expect(context.definition).toBe(fixed); expect(context.task).toEqual(input.task); expect(context.device).toEqual(input.device);
    expect(context.actionProgress).toEqual(parent(input)); expect(context.path).toEqual(input.device.value.liquid_path);
    expect(context.now_ms).toBe(input.now_ms); expect(context.timestamp).toBe(new Date(input.now_ms).toISOString());
    expect(context.dependencies()).toEqual(parent(input).dependency_versions);
    expect(context.dependencies(draft.changes[1].replacement)).toEqual(draft.payload.action_result.progress.dependency_versions);
    const before = structuredClone({ task: context.task, device: context.device, draft });
    Reflect.set(parent(input), "delivered_steps", "0"); Reflect.set(input.device.value.resources[DeviceResource.Syringe], "resource_version", 999);
    Reflect.set(identity, "completion_event_id", randomUUID());
    expect({ task: context.task, device: context.device, draft }).toEqual(before);
    for (const value of [context, context.task.value.progress, context.device.value.resources, context.path.syringe_contents.value,
      draft, draft.changes[0].replacement.value, draft.payload.action_result.progress]) expect(Object.isFrozen(value)).toBe(true);
  });
});
