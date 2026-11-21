import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { WaterStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import { prepareWaterBatch } from "../../src/application/tasks/transfer/water-batch-transition.js";
import { completeWaterTask } from "../../src/application/tasks/transfer/water-completion-transition.js";
import { initialWaterProgress } from "../../src/application/tasks/transfer/water-lifecycle-context.js";
import { WaterBatchDecisionKind, WaterLifecycleError, WaterLifecycleErrorCode as Code } from "../../src/application/tasks/transfer/water-lifecycle-types.js";
import { WaterPositionReservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import { WaterDispenseDriver } from "../../src/application/tasks/transfer/water-dispense-driver.js";
import { WaterDispenseExecutionStatus } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterPumpContext } from "../fixtures/water-pump.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

const childId = fixtureId(1600), completionId = fixtureId(1700);
function context(total = 100, delivered = 0): ActionContext {
  const raw = createWaterPumpContext(), progress = raw.task.value.progress;
  if (progress?.action !== ActionType.Water || progress.completed || !progress.transfer_progress) throw new Error("Water progress unavailable.");
  const task: ActionContext["task"] = { ...raw.task, value: { ...raw.task.value, plan: { ...raw.task.value.plan,
    move_list: [{ action: ActionType.Water, volume_ml: total * 25 / 1000000, target_tube: 0 }] },
    budgets: raw.task.value.budgets.map(budget => ({ ...budget, budget_nl: (total * 25).toString(), used_steps: delivered.toString(), reserved_steps: "0" })) } };
  const fixed = ValidatedTaskDefinition.create(task); if (!fixed) throw new Error("Fixed water unavailable.");
  const initial = initialWaterProgress(fixed, 0, progress.node_id);
  const parent: typeof initial = delivered === 0 ? initial : { ...initial, stage: WaterStage.Dispense, delivered_steps: delivered.toString(), batch_steps: delivered.toString(),
    transfer_progress: { ...progress.transfer_progress, stage: TransferStage.Done, selected_steps: delivered.toString(), confirmed_steps: delivered.toString() },
    dependency_versions: positionDependencyVersions(raw.device) };
  return { ...raw, now_ms: 3000, task: { ...task, value: { ...task.value, progress: parent } } };
}
function volume(input: ActionContext, numerator: string, denominator = "1"): ActionContext {
  const path = input.device.value.liquid_path; if (path.knowledge !== StateCertainty.Known) throw new Error("Known contents unavailable.");
  return { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...path,
    syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, volume_nl: { numerator, denominator } } } } } } };
}
function completed(input = context(100, 100)): ActionContext {
  const z = input.device.value.resources.Z, parent = input.task.value.progress;
  if (z.position.knowledge !== StateCertainty.Known || parent?.action !== ActionType.Water || parent.completed) throw new Error("Water completion unavailable.");
  const device = { ...input.device, value: { ...input.device.value, resources: { ...input.device.value.resources, Z: { ...z, position: { ...z.position, value: 0 } } } } };
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...parent, dependency_versions: positionDependencyVersions(device) } } } };
}
function prepared(input: ActionContext) {
  const decision = prepareWaterBatch(input, childId); if (decision.kind !== WaterBatchDecisionKind.Prepared) throw new Error("Batch unavailable."); return decision.transition;
}
function expectError(run: () => unknown, code: Code) { expect(run).toThrowError(expect.objectContaining({ name: WaterLifecycleError.name, code })); }
describe("加水余液批次与完成候选", () => {
  it("固定任务构造初始进度，准备预算后可直接构造定位预留", () => {
    const input = context(), before = structuredClone(input), transition = prepared(input), task = transition.changes[0].replacement;
    expect(input.task.value.progress).toMatchObject({ stage: WaterStage.Inspect, total_steps: "100", delivered_steps: "0", transfer_progress: null });
    expect(task.value).toMatchObject({ budgets: [{ used_steps: "0", reserved_steps: "100" }], progress: { stage: WaterStage.Target, batch_index: 0,
      delivered_steps: "0", batch_steps: "100", transfer_progress: { node_id: childId, stage: TransferStage.Lift, selected_steps: "100", confirmed_steps: "0" } } });
    expect(transition).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version });
    expect(WaterPositionReservation.create({ ...input, task }).unit.command.operation).toBe("MZ");
    expect(input).toEqual(before); expect(Object.isFrozen(transition.changes[0].replacement.value.progress)).toBe(true);
  });
  it.each([["1500", "1", "60"], ["125", "2", "2"]])("余量 %s/%s nl 按完整脉冲选量 %s", (numerator, denominator, steps) => {
    const input = volume(context(), numerator, denominator), next = prepared(input).changes[0].replacement;
    expect(next.value.budgets[0]).toMatchObject({ used_steps: "0", reserved_steps: steps });
    expect(next.value.progress).toMatchObject({ batch_steps: steps, delivered_steps: "0", transfer_progress: { selected_steps: steps } });
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator, denominator });
  });
  it.each(["segment", "stroke", "negative"])("%s 限制本批选量，保留可复用余量", mode => {
    const base = context(), profile = base.task.value.snapshot.resource_profiles.SYRINGE;
    const selectedProfile = mode === "segment" ? { ...profile, max_delta: 30 }
      : mode === "stroke" ? { ...profile, min_position: 40 } : { ...profile, direction: AxisDirection.Negative, max_position: 160 };
    const input = { ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...base.task.value.snapshot,
      resource_profiles: { ...base.task.value.snapshot.resource_profiles, SYRINGE: selectedProfile } } } } };
    expect(prepared(input).changes[0].replacement.value.progress).toMatchObject({ batch_steps: mode === "segment" ? "30" : "60" });
  });
  it.each(["0", "24"])("余量 %s nl 不足 1 脉冲时请求取液并保持原值", numerator => {
    const input = volume(context(), numerator), before = structuredClone(input);
    expect(prepareWaterBatch(input, childId)).toEqual({ kind: WaterBatchDecisionKind.IntakeRequired }); expect(input).toEqual(before);
  });
  it("后续批次保留已有用量及已送量，分配新子节点", () => {
    const input = volume(completed(context(150, 40)), "1500"), next = prepared(input).changes[0].replacement;
    expect(next.value.budgets[0]).toMatchObject({ used_steps: "40", reserved_steps: "60" });
    expect(next.value.progress).toMatchObject({ total_steps: "150", delivered_steps: "40", batch_index: 1, batch_steps: "60", transfer_progress: { node_id: childId, confirmed_steps: "0" } });
  });
  it("整动作剩余量小于可信余量时只预留剩余脉冲", () => {
    const input = completed(context(100, 40)), before = structuredClone(input), task = prepared(input).changes[0].replacement;
    expect(task.value.budgets[0]).toMatchObject({ used_steps: "40", reserved_steps: "60" });
    expect(task.value.progress).toMatchObject({ total_steps: "100", delivered_steps: "40", batch_index: 1, batch_steps: "60" });
    expect(input).toEqual(before);
  });
  it("预算占用、错误来源、未知内容及错误子身份均拒绝", () => {
    const base = context(), path = base.device.value.liquid_path; if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required.");
    expectError(() => prepared({ ...base, task: { ...base.task, value: { ...base.task.value, budgets: base.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) } } }), Code.InvalidState);
    expectError(() => prepared({ ...base, device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path,
      syringe_contents: { ...path.syringe_contents, value: { ...path.syringe_contents.value, source_id: fixtureId(44) } } } } } }), Code.PreconditionFailed);
    expectError(() => prepared({ ...base, device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, knowledge: StateCertainty.Unknown,
      syringe_contents: { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: base.device.value.device_state_version,
        unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: null } } } } }), Code.PreconditionFailed);
    expectError(() => prepareWaterBatch(base, "invalid"), Code.InvalidIdentity);
    expectError(() => prepareWaterBatch(base, base.task.value.progress!.node_id), Code.InvalidIdentity);
  });
  it("有可信余量但当前方向无行程时拒绝准备", () => {
    const base = context(), pump = base.device.value.resources.SYRINGE;
    const position = pump.position;
    if (position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    expectError(() => prepared({ ...base, device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources,
      SYRINGE: { ...pump, position: { ...position, value: base.task.value.snapshot.resource_profiles.SYRINGE.min_position } } } } } }), Code.PreconditionFailed);
  });
  it("完整动作建立加水完成依据并保留可信余液、来源和库存", () => {
    const input = volume(completed(), "1250"), before = structuredClone(input), result = completeWaterTask(input, completionId), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ status: TaskStatus.Succeeded, finished_at: "1970-01-01T00:00:03.000Z", progress: { stage: WaterStage.Done, completed: true, delivered_steps: "100" } });
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(result.action_result).toMatchObject({ progress: task.value.progress, evidence_ids: [completionId] });
    expect(device.value.liquid_path).toMatchObject({ last_completed_action: { action: ActionType.Water, action_id: fixtureId(201), event_id: completionId },
      skip_basis: { kind: "water_completed", liquid_path_version: device.value.liquid_path.version, evidence_ids: [completionId] }, invalidated_by: null });
    expect(device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(device.value.liquid_path.valve).toEqual(input.device.value.liquid_path.valve); expect(device.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(input).toEqual(before); expect(Object.isFrozen(result.changes[1].replacement.value.liquid_path)).toBe(true);
  });
  it("存在后续动作时保持运行并清空当前进度", () => {
    const base = completed(), input: ActionContext = { ...base, task: { ...base.task, value: { ...base.task.value, action_ids: [...base.task.value.action_ids, fixtureId(203)],
      plan: { ...base.task.value.plan, move_list: [...base.task.value.plan.move_list, { action: ActionType.Wait, seconds: 1 }] } } } };
    const result = completeWaterTask(input, completionId);
    expect(result.changes[0].replacement.value).toMatchObject({ status: TaskStatus.Running, action_index: 1, progress: null, finished_at: null });
    expect(result.action_result.progress).toMatchObject({ action: ActionType.Water, completed: true, action_index: 0 });
  });
  it("未达到总量、确认量不足、预算占用及旧依赖阻止父完成", () => {
    expectError(() => completeWaterTask(completed(context(150, 100)), completionId), Code.InvalidState);
    const base = completed(), parent = base.task.value.progress;
    if (parent?.action !== ActionType.Water || parent.completed || !parent.transfer_progress) throw new Error("Done batch unavailable.");
    const transfer = parent.transfer_progress;
    expectError(() => completeWaterTask({ ...base, task: { ...base.task, value: { ...base.task.value,
      progress: { ...parent, transfer_progress: { ...transfer, confirmed_steps: "99" } } } } }, completionId), Code.InvalidState);
    expectError(() => completeWaterTask({ ...base, task: { ...base.task, value: { ...base.task.value, budgets: base.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) } } }, completionId), Code.InvalidState);
    expectError(() => completeWaterTask({ ...base, device: { ...base.device, value: { ...base.device.value, device_state_version: base.device.value.device_state_version + 1 } } }, completionId), Code.PreconditionFailed);
    expectError(() => completeWaterTask(base, "invalid"), Code.InvalidIdentity);
    expectError(() => completeWaterTask(context(100, 100), completionId), Code.PreconditionFailed);
  });
  it("独立模拟 Pico 驱动成功后构造父完成，两实体仍保持未发布", async () => {
    const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 100 });
    try {
      const driver = new WaterDispenseDriver({ ...env.options, next_id: randomUUID });
      expect((await driver.execute({ task_id: env.input.task.entity_id, expected_task_version: env.input.task.value.task_version,
        identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, correlation: {} })).status).toBe(WaterDispenseExecutionStatus.Succeeded);
      const before = env.current(), candidate = completeWaterTask(before, completionId);
      expect(candidate.changes[0].replacement.value.status).toBe(TaskStatus.Succeeded);
      expect(candidate.changes[1].replacement.value.liquid_path.last_completed_action?.event_id).toBe(completionId);
      expect(env.current()).toMatchObject({ task: before.task, device: before.device }); expect(before.task.value.status).toBe(TaskStatus.Running);
    } finally { await env.port.close(); }
  }, 30000);
});
