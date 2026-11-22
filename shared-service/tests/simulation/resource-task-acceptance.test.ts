import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import type { TaskAcceptanceContext } from "../../src/application/tasks/core/task-acceptance.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { TaskAcceptedDraftSchema } from "../../../contracts/src/task-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TaskAcceptanceError } from "../../src/application/tasks/core/task-acceptance.js";
import { prepareResourceTaskAcceptance } from "../../src/infrastructure/simulation/resource-task-acceptance.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { createAcceptanceResourcesFixture, resourceIds } from "../fixtures/acceptance-resources.js";
import { fixtureId } from "../fixtures/action-context.js";

const validateDraft = createValidator(TaskAcceptedDraftSchema);
function context(plan: Plan): TaskAcceptanceContext {
  const task_id = fixtureId(203);
  return { task_id, action_ids: plan.move_list.map((_, index) => fixtureId(2010 + index)),
    commit_id: fixtureId(3000), now_ms: 1000,
    correlation: { purpose: ClientPurpose.Mcp, task_id, operation_id: fixtureId(2000) } };
}
function fixture() {
  const snapshot = createSimulationSnapshot(), resources = createAcceptanceResourcesFixture();
  const batch = resources.batches[0], source = snapshot.sources[0];
  if (!batch || !source?.batch_id) throw new Error("受理夹具缺少来源批次。");
  batch.batch_id = source.batch_id;
  const sourcePosition = { x: 0, y: 0, depth_z: 1 };
  const submitted_plan: Plan = { initial_volumes_ml: { "0": 0 }, move_list: [
    { action: ActionType.Start }, { action: ActionType.Add, source: sourcePosition, volume_ml: 0.1, target_tube: 0 },
    { action: ActionType.Dropwise, source: sourcePosition, volume_ml: 0.1, target_tube: 0 },
    { action: ActionType.Titrate, source: sourcePosition, volume_ml: 0.1, target_tube: 0,
      vision_project_id: resourceIds.project, vision_project_version: 1 },
    { action: ActionType.Clean, cycles: 1 }, { action: ActionType.Water, volume_ml: 0.1, target_tube: 0 },
    { action: ActionType.Uv, volume_ml: 0.1 }, { action: ActionType.Shake, cycles: 1 }, { action: ActionType.Wait, seconds: 1 },
  ] };
  return { snapshot, resources, submitted_plan, context: context(submitted_plan) };
}

describe("完整资源任务候选", () => {
  it("混合液体计划保存固定项目、独立资源和逐动作预算", () => {
    const input = fixture(), before = structuredClone(input);
    const draft = prepareResourceTaskAcceptance(input), task = draft.changes[0].replacement.value;
    expect(validateDraft(draft).valid).toBe(true);
    expect(draft.payload.submitted_plan).toEqual(input.submitted_plan);
    expect(draft.payload.submitted_plan).not.toBe(input.submitted_plan);
    expect(task.plan.move_list).toHaveLength(9);
    expect(task.plan.move_list[1]).toMatchObject({ action: "add", post_clean_count: 0 });
    expect(task.plan.move_list[1]).not.toBe(input.submitted_plan.move_list[1]);
    expect(task.snapshot).toEqual(input.snapshot);
    expect(task.snapshot).not.toBe(input.snapshot);
    expect(task.acceptance_resources).toEqual(input.resources);
    expect(task.acceptance_resources?.projects[0]).not.toBe(input.resources.projects[0]);
    expect(task.acceptance_resources?.models[0]?.labels).not.toBe(input.resources.models[0]?.labels);
    expect(task.action_ids).toEqual(input.context.action_ids);
    expect(task.action_ids).not.toBe(input.context.action_ids);
    expect(task.budgets).toEqual([1, 2, 3, 5, 6].map((action_index) => ({
      action_index, action_id: input.context.action_ids[action_index], budget_nl: "100000", used_steps: "0", reserved_steps: "0",
      calibration_id: input.snapshot.calibrations[action_index === 6 ? "UV" : "SYRINGE"].calibration_id, calibration_version: 1,
    })));
    expect(task).toMatchObject({ status: "accepted", task_version: 1, plan_revision: 1, progress_seq: 0,
      action_index: 0, progress: null, pause: null, inflight_unit: null, started_at: null, finished_at: null,
      created_at: "1970-01-01T00:00:01.000Z", updated_at: "1970-01-01T00:00:01.000Z", cancel_intent: false });
    expect(input).toEqual(before);
  });

  it("非液体计划保存独立空资源包与空预算", () => {
    const submitted_plan: Plan = { move_list: [{ action: ActionType.Start }, { action: ActionType.Clean, cycles: 1 },
      { action: ActionType.Shake, cycles: 1 }, { action: ActionType.Wait, seconds: 1 }] };
    const resources = createEmptyTaskAcceptanceResources();
    const draft = prepareResourceTaskAcceptance({ submitted_plan, resources, snapshot: createSimulationSnapshot(), context: context(submitted_plan) });
    const task = draft.changes[0].replacement.value;
    expect(validateDraft(draft).valid).toBe(true);
    expect(task.budgets).toEqual([]);
    expect(task.acceptance_resources).toEqual(resources);
    expect(task.acceptance_resources).not.toBe(resources);
    expect(task.plan.initial_volumes_ml).toEqual({});
    expect(task.plan.move_list).toEqual(submitted_plan.move_list);
  });

  it("固定项目版本失效时拒绝候选并保留动作路径", () => {
    const input = fixture();
    input.submitted_plan.move_list = input.submitted_plan.move_list.map((action) => action.action === ActionType.Titrate
      ? { ...action, vision_project_version: 2 } : action);
    try { prepareResourceTaskAcceptance(input); }
    catch (error) {
      expect(error).toBeInstanceOf(TaskAcceptanceError);
      expect(error).toMatchObject({ code: "INVALID_PREFLIGHT", issues: expect.arrayContaining([
        expect.objectContaining({ path: "/move_list/3/vision_project_version", code: "INVALID_REFERENCE" }),
      ]) });
      return;
    }
    throw new Error("失效项目版本未阻止候选构造。");
  });
});
