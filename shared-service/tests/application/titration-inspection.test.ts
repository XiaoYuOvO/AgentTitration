import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext, ActionIdentity } from "../../src/application/actions/action-command.js";
import { TitrationInspectionContext, TitrationInspectionError, TitrationInspectionErrorCode, initialTitrationProgress } from "../../src/application/actions/titration-inspection-context.js";
import { TitrationInspectionDecisionKind, inspectTitration } from "../../src/application/actions/titration-inspection.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationInspectionInput, titrationInspectionIdentity } from "../fixtures/titration-inspection.js";

function withTask(input: ActionContext, patch: Partial<ActionContext["task"]["value"]>): ActionContext {
  return { ...input, task: { ...input.task, value: { ...input.task.value, ...patch } } };
}
function resources(input: ActionContext): TaskAcceptanceResources {
  const value = input.task.value.acceptance_resources;
  if (!value) throw new Error("Titration resources required.");
  return value;
}
function withResources(input: ActionContext, patch: Partial<TaskAcceptanceResources>): ActionContext {
  return withTask(input, { acceptance_resources: { ...resources(input), ...patch } });
}
function running(input = createTitrationInspectionInput(), identity: ActionIdentity<ActionType.Titrate> = titrationInspectionIdentity): ActionContext {
  const definition = ValidatedTaskDefinition.create(input.task);
  if (!definition) throw new Error("Fixed titration required.");
  return withTask(input, { status: TaskStatus.Running, started_at: input.task.value.created_at,
    progress: initialTitrationProgress(definition, identity, input.task.value.plan_revision) });
}
function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed) throw new Error("Initial titration required.");
  return progress;
}
function advance(input: ActionContext) {
  const result = inspectTitration(input);
  expect(result.kind).toBe(TitrationInspectionDecisionKind.Advance);
  if (result.kind !== TitrationInspectionDecisionKind.Advance) throw new Error("Advance required.");
  return result.next_progress;
}

describe("滴定初始进度与首次检查", () => {
  it("精确预算和调用方会话修订生成无窗口初值", () => {
    const accepted = createTitrationInspectionInput(), definition = ValidatedTaskDefinition.create(accepted.task)!;
    const identity = { ...titrationInspectionIdentity, vision_session_id: fixtureId(302) }, progress = initialTitrationProgress(definition, identity, 7);
    expect(progress).toEqual({ schema_version: 1, action: ActionType.Titrate, ...identity, node_index: 0,
      stage: TitrationStage.Inspect, completed: false, pending_unit_id: null, plan_revision: 7, budget_nl: "575", used_steps: "0", reserved_steps: "0",
      dose_epoch: null, active_segment: null, refill_request: null, final_review: null, endpoint: null, refill_stage: null, clean_progress: null, transfer_progress: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
    expect(initialTitrationProgress(definition, identity, 7)).toEqual(progress);
    expect(Object.isFrozen(progress)).toBe(true);
    expect(Object.isFrozen(progress.dependency_versions.resource_versions)).toBe(true);
    expect(Object.isFrozen(progress.dependency_versions.sources)).toBe(true);
    expect(accepted.task.value).toMatchObject({ status: TaskStatus.Accepted, progress: null, plan_revision: 1 });
    const input = running(withTask(accepted, { plan_revision: 7 }), identity), before = structuredClone(input);
    expect(advance(input)).toEqual({ ...progress, stage: TitrationStage.Source, node_index: 1, dependency_versions: intakeDependencyVersions(input.device, []) });
    expect(input).toEqual(before);
  });

  it("动作身份、父节点、会话和非法修订统一抛输入错误", () => {
    const definition = ValidatedTaskDefinition.create(createTitrationInspectionInput().task)!;
    for (const identity of [{ ...titrationInspectionIdentity, action_id: fixtureId(999) }, { ...titrationInspectionIdentity, action_index: 1 },
      { ...titrationInspectionIdentity, node_id: "invalid" }, { ...titrationInspectionIdentity, vision_session_id: "invalid" }])
      expect(() => initialTitrationProgress(definition, identity, 1)).toThrow(TitrationInspectionError);
    for (const revision of [0, 1.5]) expect(() => initialTitrationProgress(definition, titrationInspectionIdentity, revision)).toThrow(TitrationInspectionError);
    expect(new TitrationInspectionError().code).toBe(TitrationInspectionErrorCode.InvalidInput);
    expect(TitrationInspectionErrorCode.InvalidInput).toBe("invalid_input");
  });

  it("非整数纳升的固定预算在初值和检查入口均归一为输入错误", () => {
    const input = running(), action = input.task.value.plan.move_list[0];
    if (action?.action !== ActionType.Titrate) throw new Error("Titration required.");
    const invalid = withTask(input, { plan: { ...input.task.value.plan, move_list: [{ ...action, volume_ml: 0.0005751 }] } });
    const definition = ValidatedTaskDefinition.create(invalid.task);
    expect(definition).toBeDefined();
    if (!definition) throw new Error("Structurally valid definition required.");
    expect(() => initialTitrationProgress(definition, titrationInspectionIdentity, 1)).toThrow(TitrationInspectionError);
    expect(() => inspectTitration(invalid)).toThrow(TitrationInspectionError);
  });

  it("按固定项目版本捕获上下文并冻结隔离调用方引用", () => {
    const initial = running(), fixedResources = resources(initial), project = fixedResources.projects[0]!;
    const input = withResources(initial, { projects: [{ ...project, vision_project_version: 2 }, project] });
    const fixed = ValidatedTaskDefinition.create(input.task)!, captured = TitrationInspectionContext.create(input, fixed);
    expect(captured.definition).toBe(fixed);
    expect(captured.project).toEqual(project);
    expect(captured.project).not.toBe(project);
    expect(captured.action).toEqual(fixed.plan.move_list[0]);
    expect(captured.progress).toEqual(parent(input));
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(303)]);
    Reflect.set(project, "vision_project_version", 3);
    expect(captured.device.value.unresolved_effects).toEqual([]);
    expect(captured.project.vision_project_version).toBe(1);
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen(captured.project.content.end_points)).toBe(true);
    expect(Object.isFrozen(captured.task.value.budgets)).toBe(true);
    expect(Object.isFrozen(captured.device.value.liquid_path.syringe_contents)).toBe(true);
  });

  it("空余量和不足一个完整脉冲进来源，同来源完整或分数脉冲进目标", () => {
    const cases = [["0", "7", TitrationStage.Source], ["25", "1", TitrationStage.Target], ["75", "2", TitrationStage.Target],
      ["1", "2", TitrationStage.Source], ["49", "2", TitrationStage.Source]] as const;
    for (const [numerator, denominator, stage] of cases) {
      const input = running(createTitrationInspectionInput(numerator, denominator)), before = structuredClone(input), result = inspectTitration(input);
      expect(result).toEqual({ kind: TitrationInspectionDecisionKind.Advance,
        next_progress: { ...parent(input), stage, node_index: 1, dependency_versions: intakeDependencyVersions(input.device, []) } });
      expect(input).toEqual(before);
      expect(Object.isFrozen(result)).toBe(true);
      expect(Object.isFrozen(result.next_progress.dependency_versions.resource_versions)).toBe(true);
    }
  });

  it("缺失资源、项目版本、模型标签或来源批次均在资源门禁拒绝", () => {
    const input = running(), fixedResources = resources(input), project = fixedResources.projects[0]!, model = fixedResources.models[0]!, batch = fixedResources.batches[0]!;
    const { acceptance_resources: _resources, ...withoutResources } = input.task.value;
    const changed = [
      { ...input, task: { ...input.task, value: withoutResources } },
      withResources(input, { projects: [] }),
      withResources(input, { projects: [{ ...project, vision_project_version: 2 }] }),
      withResources(input, { models: [] }),
      withResources(input, { models: [{ ...model, labels: model.labels.map(label => label.label_id === "after" ? { ...label, label_id: "other_after" } : label) }] }),
      withResources(input, { models: [{ ...model, labels: model.labels.map(label => label.label_id === "before" ? { ...label, label_id: "other_before" } : label) }] }),
      withResources(input, { batches: [] }),
      withResources(input, { batches: [{ ...batch, batch_id: fixtureId(52) }] }),
      withResources(input, { batches: [{ ...batch, concentration: batch.concentration && { ...batch.concentration, value: 0.2 } }] }),
    ];
    for (const value of changed) expect(() => inspectTitration(value)).toThrow(TitrationInspectionError);
  });

  it("固定来源和完整计划语义在机械选择前复核", () => {
    const input = running(), snapshot = input.task.value.snapshot, action = input.task.value.plan.move_list[0];
    if (action?.action !== ActionType.Titrate) throw new Error("Titration required.");
    const source = snapshot.sources.find(value => value.source_id === fixtureId(41))!;
    for (const sources of [snapshot.sources.filter(value => value !== source), snapshot.sources.map(value => value === source ? { ...value, active: false } : value)])
      expect(() => inspectTitration(withTask(input, { snapshot: { ...snapshot, sources } }))).toThrow(TitrationInspectionError);
    expect(() => inspectTitration(withTask(input, { plan: { ...input.task.value.plan,
      move_list: [{ ...action, source: { ...action.source, depth_z: 1000000 } }] } }))).toThrow(TitrationInspectionError);
    expect(() => inspectTitration(withTask(input, { action_ids: [...input.task.value.action_ids, fixtureId(304)],
      plan: { ...input.task.value.plan, move_list: [action, { action: ActionType.Wait, seconds: 0.0001 }] } }))).toThrow(TitrationInspectionError);
  });

  it("不同来源、不同批次和精确超容量普通暂停并保留初值", () => {
    const original = running(createTitrationInspectionInput("25")), path = original.device.value.liquid_path;
    if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known contents required.");
    const differentBatch: ActionContext = { ...original, device: { ...original.device, value: { ...original.device.value,
      liquid_path: { ...path, syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, batch_id: fixtureId(52) } } } } } };
    for (const input of [running(createTitrationInspectionInput("25", "1", fixtureId(42))), differentBatch, running(createTitrationInspectionInput("10000001", "2"))]) {
      const before = structuredClone(input);
      expect(inspectTitration(input)).toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: parent(input) });
      expect(input).toEqual(before);
    }
  });

  it("未知液路或设备未决影响锁定暂停且不改进度", () => {
    const input = running(), unknown = { ...input, device: createActionContext().device };
    const unresolved = { ...input, device: { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(305)] } } };
    for (const changed of [unknown, unresolved]) {
      const before = structuredClone(changed), result = inspectTitration(changed);
      expect(result).toEqual({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true, next_progress: parent(input) });
      expect(changed).toEqual(before);
      expect(Object.isFrozen(result.next_progress)).toBe(true);
    }
  });

  it("父进度、预算和任务修订篡改在首次检查拒绝", () => {
    const input = running(), progress = parent(input), budget = input.task.value.budgets[0]!;
    for (const patch of [{ budget_nl: "576" }, { used_steps: "1" }, { reserved_steps: "1" }, { node_index: 1 },
      { plan_revision: 2 }, { dose_epoch: fixtureId(306) }])
      expect(() => inspectTitration(withTask(input, { progress: { ...progress, ...patch } }))).toThrow(TitrationInspectionError);
    for (const budgets of [[], [budget, { ...budget, budget_nl: "576" }], [{ ...budget, budget_nl: "576" }], [{ ...budget, used_steps: "1" }],
      [{ ...budget, reserved_steps: "1" }], [{ ...budget, calibration_id: fixtureId(307) }], [{ ...budget, calibration_version: budget.calibration_version + 1 }]])
      expect(() => inspectTitration(withTask(input, { budgets }))).toThrow(TitrationInspectionError);
    expect(() => inspectTitration(withTask(input, { plan_revision: 2 }))).toThrow(TitrationInspectionError);
  });

  it("复用定义仍复核固定计划快照及动作身份，并要求任务正在运行", () => {
    const input = running(), fixed = ValidatedTaskDefinition.create(input.task)!, action = input.task.value.plan.move_list[0];
    if (action?.action !== ActionType.Titrate) throw new Error("Titration required.");
    for (const changed of [
      withTask(input, { plan: { ...input.task.value.plan, move_list: [{ ...action, volume_ml: 0.0006 }] } }),
      withTask(input, { snapshot: { ...input.task.value.snapshot, config_version: 2 } }),
      withTask(input, { action_ids: [fixtureId(308)] }),
      withTask(input, { status: TaskStatus.Accepted }),
      withTask(input, { cancel_intent: true }),
    ]) expect(() => inspectTitration(changed, fixed)).toThrow(TitrationInspectionError);
  });
});
