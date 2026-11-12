import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { PhysicalBasis, PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { DropwiseInspectionContext, DropwiseInspectionError, initialDropwiseProgress } from "../../src/application/actions/dropwise-inspection-context.js";
import { DropwiseInspectionDecisionKind, inspectDropwise } from "../../src/application/actions/dropwise-inspection.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { NumericError, volumeMlToNl } from "../../src/domain/numeric.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const parent_id = fixtureId(202), event_id = fixtureId(205);
const known = <T>(value: T) => ({ knowledge: PhysicalKnowledge.Known, value, basis: PhysicalBasis.CommandDerived,
  evidence_ids: [event_id], device_state_version: 1, candidate: null, unknown_reason: null } as const);
function context(volume_ml = 0.000575): ActionContext {
  const base = createActionContext(), calibration = base.task.value.snapshot.calibrations.SYRINGE;
  const task: ActionContext["task"] = { ...base.task, value: { ...base.task.value,
    plan: { move_list: [{ action: ActionType.Dropwise, source: { x: 0, y: 0, depth_z: 1 }, volume_ml, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } },
    budgets: [{ action_id: base.task.value.action_ids[0]!, action_index: 0, budget_nl: volumeMlToNl(volume_ml).toString(), used_steps: "0", reserved_steps: "0",
      calibration_id: calibration.calibration_id, calibration_version: calibration.version }] } };
  const definition = ValidatedTaskDefinition.create(task); if (!definition) throw new Error("Fixed dropwise required.");
  return { ...base, task: { ...task, value: { ...task.value, progress: initialDropwiseProgress(definition, 0, parent_id) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...base.device.value.liquid_path, knowledge: PhysicalKnowledge.Known,
      syringe_contents: known({ volume_nl: { numerator: "0", denominator: "7" }, source_id: null, batch_id: null }),
      valve: { valve_version: 3, output_us: known(1500) }, evidence_ids: [event_id] } } } };
}
function contents(input: ActionContext, numerator: string, denominator = "1", source_id = fixtureId(41), batch_id = fixtureId(51)): ActionContext {
  const path = input.device.value.liquid_path; if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
  return { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...path,
    syringe_contents: known({ volume_nl: { numerator, denominator }, source_id, batch_id }) } } } };
}
function advance(input: ActionContext) {
  const result = inspectDropwise(input); expect(result.kind).toBe(DropwiseInspectionDecisionKind.Advance);
  if (result.kind !== DropwiseInspectionDecisionKind.Advance) throw new Error("Advance required."); return result.next_progress;
}
describe("滴加初始分份与首次检查", () => {
  it("固定23脉冲按10份初始化首份2，空内容进入来源且保持原预算和份下标", () => {
    const input = context(), before = structuredClone(input), next = advance(input);
    expect(input.task.value.progress).toMatchObject({ action: ActionType.Dropwise, stage: DropwiseStage.Inspect, completed: false,
      total_steps: "23", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", batch_index: 0, deadline_at: null });
    expect(next).toMatchObject({ stage: DropwiseStage.Source, node_index: 1, delivered_steps: "0", portion_index: 0, portion_steps: "2",
      portion_delivered_steps: "0", batch_index: 0, transfer_progress: null, clean_progress: null });
    expect(next.dependency_versions).toEqual(intakeDependencyVersions(input.device, []));
    expect(input).toEqual(before); expect(Object.isFrozen(next)).toBe(true); expect(Object.isFrozen(next.dependency_versions.resource_versions)).toBe(true);
  });
  it("零脉冲、脉冲不足份数与非法节点拒绝", () => {
    expect(() => context(0.000024)).toThrow(NumericError); expect(() => context(0.00005)).toThrow(NumericError);
    const input = context(), fixed = ValidatedTaskDefinition.create(input.task)!;
    expect(() => initialDropwiseProgress(fixed, 0, "invalid")).toThrow(DropwiseInspectionError);
    expect(() => initialDropwiseProgress(fixed, 1, parent_id)).toThrow(DropwiseInspectionError);
  });
  it.each([["25", "1", DropwiseStage.Target], ["75", "2", DropwiseStage.Target], ["1", "2", DropwiseStage.Source]])("同来源余量%s/%s按完整脉冲选择%s", (numerator, denominator, stage) => {
    const input = contents(context(), numerator, denominator), before = structuredClone(input);
    expect(advance(input)).toMatchObject({ stage, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0" }); expect(input).toEqual(before);
  });
  it("不同来源或批次的非空余液普通暂停，超容量同样暂停", () => {
    const input = context();
    for (const changed of [contents(input, "25", "1", fixtureId(42)), contents(input, "25", "1", fixtureId(41), fixtureId(52)), contents(input, "5000001")])
      expect(inspectDropwise(changed)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
  });
  it("未知内容和未决影响锁定，候选值不能替代已知事实", () => {
    const input = context();
    expect(inspectDropwise({ ...input, device: createActionContext().device })).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true, next_progress: input.task.value.progress });
    expect(inspectDropwise({ ...input, device: { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(260)] } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
  });
  it("来源缺失、停用或重复及位置无法解析时暂停", () => {
    const input = context(), snapshot = input.task.value.snapshot, source = snapshot.sources.find(value => value.kind === SourceContainerKind.Grid && value.grid.x === 0 && value.grid.y === 0);
    if (!source) throw new Error("Grid required.");
    for (const sources of [snapshot.sources.filter(value => value !== source), snapshot.sources.map(value => value === source ? { ...value, active: false } : value), [...snapshot.sources, source]])
      expect(inspectDropwise({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, sources } } } }))
        .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.SourceUnavailable, locked: false });
    expect(inspectDropwise({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, layout: { ...snapshot.layout, targets: [] } } } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
  });
  it("同格位停用历史来源不影响唯一启用来源，两个启用来源仍暂停", () => {
    const input = context(), snapshot = input.task.value.snapshot, source = snapshot.sources.find(value => value.kind === SourceContainerKind.Grid && value.grid.x === 0 && value.grid.y === 0);
    if (!source) throw new Error("Grid required.");
    const historical = { ...source, source_id: fixtureId(280), active: false };
    const changed = { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, sources: [...snapshot.sources, historical] } } } };
    expect(advance(changed)).toMatchObject({ stage: DropwiseStage.Source, portion_steps: "2" });
    expect(inspectDropwise({ ...changed, task: { ...changed.task, value: { ...changed.task.value, snapshot: { ...snapshot, sources: [...snapshot.sources, { ...historical, active: true }] } } } }))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.SourceUnavailable, locked: false, next_progress: input.task.value.progress });
  });
  it("目标位置合法但来源下针深度越界时普通暂停并保留进度", () => {
    const input = context(), action = input.task.value.plan.move_list[0]; if (action?.action !== ActionType.Dropwise) throw new Error("Dropwise required.");
    const changed = { ...input, task: { ...input.task, value: { ...input.task.value, plan: { ...input.task.value.plan,
      move_list: [{ ...action, source: { ...action.source, depth_z: 1000000 } }] } } } }, before = structuredClone(changed);
    expect(inspectDropwise(changed)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
    expect(changed).toEqual(before);
  });
  it("预算和首份进度失配在阶段选择前拒绝，固定定义不被替换", () => {
    const input = context(), progress = input.task.value.progress; if (progress?.action !== ActionType.Dropwise) throw new Error("Dropwise required.");
    for (const patch of [{ total_steps: "24" }, { portion_index: 1 }, { portion_steps: "3" }, { portion_delivered_steps: "1" }, { delivered_steps: "1" }, { batch_index: 1 }, { deadline_at: new Date(5000).toISOString() }])
      expect(() => inspectDropwise({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, ...patch } } } })).toThrow(DropwiseInspectionError);
    const budget = input.task.value.budgets[0]!;
    for (const budgets of [[], [{ ...budget, used_steps: "1" }], [{ ...budget, reserved_steps: "1" }], [{ ...budget, calibration_version: budget.calibration_version + 1 }]])
      expect(() => inspectDropwise({ ...input, task: { ...input.task, value: { ...input.task.value, budgets } } })).toThrow(DropwiseInspectionError);
    const fixed = ValidatedTaskDefinition.create(input.task)!;
    expect(() => inspectDropwise({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...input.task.value.snapshot, config_version: 2 } } } }, fixed)).toThrow(DropwiseInspectionError);
  });
  it("专用上下文冻结捕获值并隔离调用方后续修改", () => {
    const input = context(), captured = DropwiseInspectionContext.create(input);
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(270)]); expect(captured.device.value.unresolved_effects).toEqual([]);
    expect(Object.isFrozen(captured.device.value.liquid_path.syringe_contents)).toBe(true); expect(Object.isFrozen(captured.task.value.budgets)).toBe(true);
  });
});
