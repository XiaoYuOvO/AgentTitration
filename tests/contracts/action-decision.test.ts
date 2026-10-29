import { describe, expect, it } from "vitest";
import { CompletedActionProgressSchema } from "../../contracts/src/action-progress.js";
import { ActionResultSchema, NonVisualDecisionSchema, createNonVisualDecisionValidator } from "../../contracts/src/action-decision.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const deadline_at = "2026-01-01T00:00:01Z";
const progress = {
  schema_version: 1, action: "wait", action_id: id, action_index: 0, node_id: id, node_index: 0,
  dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
    valve_version: null, liquid_path_version: null, sources: [] },
  pending_unit_id: null, stage: "waiting", completed: false, deadline_at,
};
const completed = { ...progress, stage: "done", completed: true };
const result = { schema_version: 1, completed_at: deadline_at, progress: completed, evidence_ids: [id] };
const check = createNonVisualDecisionValidator();

describe("非视觉动作决策", () => {
  it("等待保存确定截止点，暂停保留原进度", () => {
    const wait = { schema_version: 1, kind: "wait", deadline_at, next_progress: progress };
    expect(check(wait).valid).toBe(true);
    expect(check({ ...wait, deadline_at: null }).valid).toBe(false);
    expect(check({ ...wait, deadline_at: "2026-01-01T00:00:01" }).valid).toBe(false);
    expect(check({ schema_version: 1, kind: "pause", next_progress: progress, pause: {
      pause_id: id, action_id: id, reason: "manual_pause", locked: false,
      required_items: [], allowed_operations: ["resume", "cancel"], reconciliation_id: null,
    } }).valid).toBe(true);
  });

  it("完成结果和下一进度都必须已完成", () => {
    const done = { schema_version: 1, kind: "done", result, next_progress: completed };
    expect(check(done).valid).toBe(true);
    const mismatch = { ...done, result: { ...result, progress: { ...completed, node_index: 1 } } };
    expect(createValidator(NonVisualDecisionSchema)(mismatch).valid).toBe(true);
    expect(check(mismatch)).toMatchObject({ valid: false, issues: [{ path: "/result/progress", code: "progress_mismatch" }] });
    const { action, ...rest } = completed;
    expect(check({ ...done, result: { ...result, progress: { ...rest, action } } }).valid).toBe(true);
    expect(check({ ...done, next_progress: progress }).valid).toBe(false);
    expect(check({ ...done, result: { ...result, progress } }).valid).toBe(false);
    expect(check({ ...done, result: { ...result, evidence_ids: [id, id] } }).valid).toBe(false);
    const completeOnly = createValidator(CompletedActionProgressSchema);
    expect(completeOnly(completed).valid).toBe(true);
    expect(completeOnly(progress).valid).toBe(false);
    expect(completeOnly({ ...completed, completed: false }).valid).toBe(false);
  });

  it("结果、等待和外壳均关闭未知字段", () => {
    const validateResult = createValidator(ActionResultSchema);
    expect(validateResult(result).valid).toBe(true);
    expect(validateResult({ ...result, success: true }).valid).toBe(false);
    expect(check({ schema_version: 1, kind: "wait", deadline_at, next_progress: progress, promise: {} }).valid).toBe(false);
    expect(check({ schema_version: 1, kind: "vision", next_progress: progress }).valid).toBe(false);
  });
});
