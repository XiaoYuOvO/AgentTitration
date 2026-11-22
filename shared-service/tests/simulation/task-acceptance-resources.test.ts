import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { prepareTaskAcceptance } from "../../src/infrastructure/simulation/task-acceptance.js";
import { prepareTaskAcceptanceResources } from "../../src/infrastructure/simulation/task-acceptance-resources.js";
import { createAcceptanceResourcesFixture } from "../fixtures/acceptance-resources.js";
import { fixtureId } from "../fixtures/action-context.js";

function fixture() {
  const resources = createAcceptanceResourcesFixture(), snapshot = createSimulationSnapshot();
  const project = resources.projects[0], batch = resources.batches[0];
  const endpoint = project?.content.end_points[0], source = snapshot.sources[0];
  if (!project || !batch || !endpoint || !source?.batch_id) throw new Error("受理资源夹具不完整。");
  batch.batch_id = source.batch_id;
  const submitted_plan: Plan = { initial_volumes_ml: { "0": 0 }, move_list: [{
    action: ActionType.Titrate, source: { x: 0, y: 0, depth_z: 1 }, target_tube: 0, volume_ml: 0.1,
    vision_project_id: project.vision_project_id, vision_project_version: project.vision_project_version,
  }] };
  return { resources, snapshot, submitted_plan, project, batch, endpoint };
}
function rehash(value: ReturnType<typeof fixture>) {
  value.project.content_hash = createHash("sha256").update(canonicalJson(value.project.content)).digest("hex");
}

describe("完整受理资源组合入口", () => {
  it("串联结构、快照、资源哈希和纯前置检查，预览通过不开放滴定受理", () => {
    const value = fixture();
    const result = prepareTaskAcceptanceResources(value);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    expect(result.value.resources).toEqual(value.resources);
    expect(result.value.resources.projects[0]).not.toBe(value.project);
    expect(result.value.analysis.liquid_actions[0]).toMatchObject({ action: "titrate", requested_nl: "100000" });
    const task_id = fixtureId(203);
    expect(() => prepareTaskAcceptance({ ...value, context: {
      task_id, action_ids: [fixtureId(201)], commit_id: fixtureId(3000), now_ms: 1000,
      correlation: { purpose: ClientPurpose.Mcp, task_id, operation_id: fixtureId(2000) },
    } })).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_ACTION" }));
  });

  it("计划结构错误保留原路径，先于快照或资源错误", () => {
    const value = fixture();
    const result = prepareTaskAcceptanceResources({ ...value, submitted_plan: { move_list: [{ action: ActionType.Wait, seconds: "1" }] }, snapshot: null, resources: null });
    if (result.valid) throw new Error("错误计划被接受。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/move_list/0/seconds" }));
    expect(result.issues.every((issue) => !issue.path.startsWith("/snapshot") && !issue.path.startsWith("/resources"))).toBe(true);
  });

  it.each(["structure", "hash", "domain"])("快照%s错误只加一次前缀", (kind) => {
    const value = fixture();
    let snapshot: unknown = kind === "structure" ? { ...value.snapshot, extra: true } : { ...value.snapshot, content_hash: "0".repeat(64) };
    if (kind === "domain") {
      const content = Object.fromEntries(Object.entries(value.snapshot).filter(([key]) => key !== "content_hash"));
      content["bindings"] = { ...value.snapshot.bindings, uv_pump: fixtureId(999) };
      snapshot = { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") };
    }
    const result = prepareTaskAcceptanceResources({ ...value, snapshot, resources: null });
    if (result.valid) throw new Error("错误快照被接受。");
    expect(result.issues.every((issue) => issue.path.startsWith("/snapshot/"))).toBe(true);
    expect(result.issues.some((issue) => issue.path.startsWith("/resources"))).toBe(false);
  });

  it("资源哈希错误先于语义错误，重算后仍拒绝悬空标签", () => {
    const value = fixture(); value.endpoint.end_point_label_id = "missing";
    const first = prepareTaskAcceptanceResources(value);
    if (first.valid) throw new Error("错误哈希被接受。");
    expect(first.issues).toEqual([expect.objectContaining({ path: "/resources/projects/0/content_hash", code: "INVALID_HASH" })]);
    rehash(value);
    const second = prepareTaskAcceptanceResources(value);
    if (second.valid) throw new Error("悬空标签被接受。");
    expect(second.issues).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/end_point_label_id", code: "INVALID_REFERENCE" }));
    expect(second).not.toHaveProperty("value");
  });

  it("正确哈希仍检查批次版本适用声明", () => {
    const value = fixture();
    value.batch.concentration = null;
    value.project.content.notes = "按旧批次独立标定为 0.1 mol/L。";
    value.project.content.concentration_basis = { batch_id: value.batch.batch_id, batch_version: 1 };
    value.batch.version = 2;
    rehash(value);
    const result = prepareTaskAcceptanceResources(value);
    if (result.valid) throw new Error("旧适用声明被接受。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/concentration_basis", code: "INVALID_REFERENCE" }));
  });

  it("整包编码错误使用资源根路径", () => {
    const value = fixture();
    const result = prepareTaskAcceptanceResources({ ...value, resources: { ...value.resources, [Symbol("extra")]: 1 } });
    expect(result).toEqual({ valid: false, issues: [{ path: "/resources", code: "INVALID_CONFIGURATION", message: "受理资源包无法按规范编码。" }] });
  });

  it("无滴定使用显式空包，并将同一limits交给领域分析", () => {
    const value = fixture();
    const input = { ...value, submitted_plan: { move_list: [{ action: ActionType.Wait, seconds: 1.001 }] }, resources: createEmptyTaskAcceptanceResources() };
    expect(prepareTaskAcceptanceResources(input).valid).toBe(true);
    const result = prepareTaskAcceptanceResources({ ...input, limits: { ...createDefaultPlanLimits(), max_wait_ms: 1000 } });
    if (result.valid) throw new Error("自定义等待上限未生效。");
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "/move_list/0/seconds", code: "OUT_OF_RANGE" }));
  });
});
