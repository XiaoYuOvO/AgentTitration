import { describe, expect, it } from "vitest";
import { PlanSchema } from "../../contracts/src/plan.js";
import { FixedPlanSchema, SimulationTaskEntitySchema, SimulationTaskSchema, TaskBudgetSchema } from "../../contracts/src/simulation-task.js";
import { createValidator } from "../../contracts/src/validation.js";
import { createSimulationSnapshot } from "../../shared-service/src/infrastructure/simulation/snapshot-fixture.js";

const id = "00000000-0000-4000-8000-000000000001";
const at = "2026-01-01T00:00:00Z";
const fixed = createValidator(FixedPlanSchema);

describe("固定计划与模拟任务存储结构", () => {
  it("受理后的计划填入全部缺省字段，原输入契约仍允许省略", () => {
    for (const action of ["add", "dropwise", "titrate"]) {
      const item = { action, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.01, target_tube: 0,
        ...(action === "titrate" ? { vision_project_id: id, vision_project_version: 1 } : {}) };
      expect(createValidator(PlanSchema)({ move_list: [item] }).valid).toBe(true);
      expect(fixed({ move_list: [item], initial_volumes_ml: {} }).valid).toBe(false);
      expect(fixed({ move_list: [{ ...item, post_clean_count: 0 }], initial_volumes_ml: {} }).valid).toBe(true);
    }
    expect(fixed({ move_list: [{ action: "wait", seconds: 1 }] }).valid).toBe(false);
    expect(fixed({ move_list: [{ action: "wait", seconds: 1 }], initial_volumes_ml: {} }).valid).toBe(true);
  });

  it("预算保留精确整数文本与标定身份", () => {
    const check = createValidator(TaskBudgetSchema);
    const budget = { action_id: id, action_index: 0, budget_nl: "900719925474099312345",
      used_steps: "9007199254740993", reserved_steps: "0", calibration_id: id, calibration_version: 1 };
    expect(check(budget).valid).toBe(true);
    for (const change of [{ budget_nl: "0" }, { used_steps: 1 }, { used_steps: "-1" },
      { reserved_steps: "01" }, { reserved_steps: "1e3" }, { calibration_version: 0 }, { extra: true }]) {
      expect(check({ ...budget, ...change }).valid).toBe(false);
    }
  });

  it("模拟任务及实体信封关闭字段，模拟标记不能改为实机", () => {
    const task = { schema_version: 1, task_id: id, mock: true, status: "accepted",
      task_version: 1, plan_revision: 1, progress_seq: 0,
      plan: { move_list: [{ action: "wait", seconds: 1 }], initial_volumes_ml: {} },
      snapshot: createSimulationSnapshot(), action_ids: [id], action_index: 0,
      progress: null, pause: null, inflight_unit: null, budgets: [],
      created_at: at, updated_at: at, started_at: null, finished_at: null, cancel_intent: false };
    const check = createValidator(SimulationTaskSchema);
    const legacy = check(task);
    expect(legacy.valid).toBe(true);
    if (!legacy.valid) throw new Error("旧任务结构被拒绝。");
    expect(legacy.value).not.toHaveProperty("acceptance_resources");
    const acceptance_resources = { schema_version: 1, projects: [], models: [], batches: [] };
    expect(check({ ...task, acceptance_resources }).valid).toBe(true);
    expect(check({ ...task, acceptance_resources: null }).valid).toBe(false);
    expect(check({ ...task, acceptance_resources: { ...acceptance_resources, extra: true } }).valid).toBe(false);
    for (const change of [{ mock: false }, { action_ids: [id, id] }, { progress_seq: -1 },
      { snapshot: null }, { started_at: "2026-01-01" }, { inflight_unit: {} }, { extra: true }]) {
      expect(check({ ...task, ...change }).valid).toBe(false);
    }
    const entity = { entity_kind: "task", entity_id: id, version: 1, value: task };
    const checkEntity = createValidator(SimulationTaskEntitySchema);
    expect(checkEntity(entity).valid).toBe(true);
    expect(checkEntity({ ...entity, version: 0 }).valid).toBe(false);
    expect(checkEntity({ ...entity, entity_kind: "device" }).valid).toBe(false);
    expect(checkEntity({ ...entity, extra: true }).valid).toBe(false);
  });
});
