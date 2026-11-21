import { describe, expect, it } from "vitest";
import { CompletedActionProgressSchema } from "../../contracts/src/action-progress.js";
import { ActionResultSchema } from "../../contracts/src/action-decision.js";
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
describe("持久化动作结果", () => {
  const check = createValidator(ActionResultSchema);
  it("接受已完成的动作进度与唯一证据", () => {
    expect(check(result).valid).toBe(true);
    expect(check({ ...result, progress }).valid).toBe(false);
    expect(check({ ...result, evidence_ids: [id, id] }).valid).toBe(false);
    expect(check({ ...result, success: true }).valid).toBe(false);
    expect(createValidator(CompletedActionProgressSchema)({ ...completed, completed: false }).valid).toBe(false);
  });
});
