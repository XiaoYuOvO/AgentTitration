import { ActionType } from "../../../contracts/src/plan.js";
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { TaskAcceptanceResourcesSchema, createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { previewVisionProject } from "../../src/domain/vision-project-validation.js";
import { analyzeSimulationPlan } from "../../src/domain/plan-analysis.js";
import { analyzeTaskAcceptanceResources } from "../../src/domain/task-acceptance-resources.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { createAcceptanceResourcesFixture, resourceIds } from "../fixtures/acceptance-resources.js";
import { fixtureId } from "../fixtures/action-context.js";

const snapshot = createSimulationSnapshot(), limits = createDefaultPlanLimits();
const mutable = createValidator(TaskAcceptanceResourcesSchema);
function fixture() {
  const resources = createAcceptanceResourcesFixture();
  const project = resources.projects[0], model = resources.models[0], batch = resources.batches[0];
  const endpoint = project?.content.end_points[0];
  const source = snapshot.sources[0];
  if (!project || !model || !batch || !endpoint || !source?.batch_id) throw new Error("资源夹具不完整。");
  batch.batch_id = source.batch_id;
  const plan: Plan = { initial_volumes_ml: { "0": 0 }, move_list: [{
    action: ActionType.Titrate, source: { x: 0, y: 0, depth_z: 1 }, target_tube: 0, volume_ml: 0.1,
    vision_project_id: project.vision_project_id, vision_project_version: project.vision_project_version,
  }] };
  return { resources, project, model, batch, endpoint, plan };
}
function run(value: ReturnType<typeof fixture>) {
  return analyzeTaskAcceptanceResources(value.plan, snapshot, value.resources, limits);
}
function issues(value: ReturnType<typeof fixture>) {
  const result = run(value);
  if (result.valid) throw new Error("错误资源被接受。");
  expect(result).not.toHaveProperty("value");
  return result.issues;
}
function bindBasis(value: ReturnType<typeof fixture>) {
  value.project.content.notes = "按当前批次独立标定为 0.1 mol/L。";
  value.project.content.concentration_basis = { batch_id: value.batch.batch_id, batch_version: value.batch.version };
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child !== null && typeof child === "object") freeze(child);
  Object.freeze(value);
}

describe("完整项目受理资源纯前置检查", () => {
  it("复用真实分析结果，多个终点仍共享一条液体额度", () => {
    const value = fixture();
    value.project.content.end_points.push({ ...value.endpoint, name: "第二终点", sample_volume_ml: null });
    const result = run(value);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    const analyzed = analyzeSimulationPlan(value.plan, snapshot, limits);
    if (!analyzed.valid) throw new Error("计划夹具无效。");
    expect(result.value.analysis).toEqual(analyzed.value);
    expect(result.value.analysis.liquid_actions).toHaveLength(1);
    expect(result.value.resources.projects[0]?.content.end_points).toHaveLength(2);
    expect(result.value.resources.batches[0]?.batch_id).toBe(snapshot.sources[0]?.batch_id);
  });

  it("模型 UUID 按大小写等价匹配，固定项目保留原文并拒绝重复模型", () => {
    const value = fixture();
    value.endpoint.model_id = value.model.model_id.toUpperCase();
    const preview = () => previewVisionProject(value.project.content, value.resources.models);
    expect(preview()).toMatchObject({ valid: true, value: { content: value.project.content, model_ids: [value.model.model_id] } });
    expect(run(value)).toMatchObject({ valid: true, value: { resources: { projects: [value.project], models: [value.model] } } });
    value.resources.models.push({ ...value.model, model_id: value.endpoint.model_id });
    expect(preview().valid).toBe(false);
    expect(issues(value)).toEqual(expect.arrayContaining([expect.objectContaining({ path: "/resources/models/1/model_id" })]));
  });

  it("无滴定时不要求添加来源和历史来源批次，并返回独立空包", () => {
    const plan: Plan = { initial_volumes_ml: { "0": 0 }, move_list: [{
      action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, target_tube: 0, volume_ml: 0.1,
    }] };
    const first = analyzeTaskAcceptanceResources(plan, snapshot, createEmptyTaskAcceptanceResources(), limits);
    const second = analyzeTaskAcceptanceResources(plan, snapshot, createEmptyTaskAcceptanceResources(), limits);
    if (!first.valid || !second.valid) throw new Error("非滴定计划被拒绝。");
    expect(first.value.resources).toEqual(createEmptyTaskAcceptanceResources());
    expect(first.value.resources.projects).not.toBe(second.value.resources.projects);
  });

  it("按精确项目版本选择，输出集合按首次引用顺序去重", () => {
    const value = fixture();
    const second = structuredClone(value.project);
    second.vision_project_version = 2;
    const otherModel = { ...value.model, model_id: fixtureId(702) };
    const endpoint = second.content.end_points[0];
    if (!endpoint) throw new Error("终点夹具为空。");
    endpoint.model_id = otherModel.model_id;
    value.resources.projects.unshift(second);
    value.resources.models.unshift(otherModel);
    const action = value.plan.move_list[0];
    if (!action || action.action !== ActionType.Titrate) throw new Error("计划夹具无效。");
    value.plan.move_list.push({ ...action, vision_project_version: 2 }, { ...action });
    const result = run(value);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    expect(result.value.resources.projects.map((item) => item.vision_project_version)).toEqual([1, 2]);
    expect(result.value.resources.models.map((item) => item.model_id)).toEqual([resourceIds.model, fixtureId(702)]);
    expect(result.value.resources.batches).toHaveLength(1);
    expect(result.value.resources.models[0]?.input_size).not.toBe(result.value.resources.models[1]?.input_size);
  });

  it.each(["id", "version"])("缺少项目%s时不回退版本", (kind) => {
    const value = fixture();
    if (kind === "id") value.resources.projects = [];
    else value.project.vision_project_version = 2;
    expect(issues(value)).toContainEqual(expect.objectContaining({
      path: `/move_list/0/vision_project_${kind}`, code: "INVALID_REFERENCE",
    }));
  });

  it("模型和两个标签都按所属模型解析", () => {
    const value = fixture();
    value.endpoint.end_point_label_id = "other";
    value.endpoint.speed_provider.params.critical_label_id = "other";
    value.resources.models.push({ ...value.model, model_id: fixtureId(702), labels: [
      { label_id: "other", name: "其他", color: "Red", class_index: 0 },
    ] });
    const errors = issues(value);
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/end_point_label_id" }));
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/speed_provider/params/critical_label_id" }));
    value.resources.models = [];
    expect(issues(value)).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/model_id" }));
  });

  it.each(["projects", "models", "batches"] as const)("拒绝重复%s身份，不采用最后一个记录", (kind) => {
    const value = fixture();
    if (kind === "projects") value.resources.projects.push(structuredClone(value.project));
    if (kind === "models") value.resources.models.push(structuredClone(value.model));
    if (kind === "batches") value.resources.batches.push({ ...value.batch, concentration: { value: 0.2, unit: ConcentrationUnit.MolL } });
    const errors = issues(value);
    expect(errors).toContainEqual(expect.objectContaining({ code: "DUPLICATE_ID" }));
    expect(errors.some((issue) => issue.code === "CONCENTRATION_MISMATCH")).toBe(false);
  });

  it("未用资源也检查终点名称和标签索引配置", () => {
    const value = fixture();
    value.plan = { move_list: [{ action: ActionType.Wait, seconds: 1 }] };
    value.project.content.end_points.push({ ...value.endpoint });
    value.model.labels.push({ label_id: "before", name: "重复", color: "Blue", class_index: 4 });
    const errors = issues(value);
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/1/name", code: "DUPLICATE_ID" }));
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/models/0/labels/2/label_id", code: "DUPLICATE_ID" }));
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/models/0/labels/2/class_index", code: "INVALID_CONFIGURATION" }));
  });

  it.each([0, 0.029])("接受精确保持秒数%s", (seconds) => {
    const value = fixture(); value.endpoint.end_point_hold_seconds = seconds;
    expect(run(value).valid).toBe(true);
  });
  it.each([{ seconds: 0.0001, code: "INVALID_PRECISION" }, { seconds: 10_000_000_000_000, code: "OUT_OF_RANGE" }])(
    "拒绝保持秒数$seconds", ({ seconds, code }) => {
      const value = fixture(); value.endpoint.end_point_hold_seconds = seconds;
      expect(issues(value)).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/end_point_hold_seconds", code }));
    },
  );
  it("样品体积检查纳升精度，不要求等于管液量或名称", () => {
    const value = fixture(); value.endpoint.sample_volume_ml = 0.0000001;
    expect(issues(value)).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/sample_volume_ml", code: "INVALID_PRECISION" }));
    value.endpoint.sample_volume_ml = 0.000001;
    value.endpoint.titrator_name = "与登记药名无关的说明";
    expect(run(value).valid).toBe(true);
  });
  it("慢速超过快速时保留参数路径", () => {
    const value = fixture(); value.endpoint.speed_provider.params.slow_speed_ml_min = 3;
    expect(issues(value)).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/speed_provider/params/slow_speed_ml_min", code: "INVALID_CONFIGURATION" }));
  });

  it.each([0, 0.10000000000000002])("已知mol/L浓度%s精确比较，0不当成未知", (concentration) => {
    const value = fixture(); value.batch.concentration = { value: concentration, unit: ConcentrationUnit.MolL };
    const errors = issues(value);
    expect(errors).toContainEqual(expect.objectContaining({ code: "CONCENTRATION_MISMATCH" }));
    expect(errors.some((issue) => issue.code === "MISSING_CONCENTRATION_BASIS")).toBe(false);
  });
  it.each([null, { value: 0.1, unit: ConcentrationUnit.MmolL as const }])("未知或其他单位%s需要显式批次依据", (concentration) => {
    const value = fixture(); value.batch.concentration = concentration;
    value.project.content.notes = `旧说明含有 ${value.batch.batch_id}`;
    expect(issues(value)).toContainEqual(expect.objectContaining({ code: "MISSING_CONCENTRATION_BASIS", path: "/resources/projects/0/content/concentration_basis" }));
    bindBasis(value);
    const result = run(value);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    expect(result.value.resources.batches[0]?.concentration).toEqual(concentration);
  });
  it("空白依据与缺少批次声明分别报告", () => {
    const value = fixture(); value.batch.concentration = null; value.project.content.notes = " \n";
    expect(issues(value).map((issue) => issue.path)).toEqual([
      "/resources/projects/0/content/notes", "/resources/projects/0/content/concentration_basis",
    ]);
  });
  it.each(["id", "version"])("批次%s变化后拒绝旧适用声明", (kind) => {
    const value = fixture(); bindBasis(value);
    if (kind === "id") value.project.content.concentration_basis = { batch_id: fixtureId(999), batch_version: 1 };
    else value.batch.version = 2;
    expect(issues(value)).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/concentration_basis", code: "INVALID_REFERENCE" }));
  });
  it("缺失项目和来源批次独立汇总，缺依赖不比较浓度", () => {
    const value = fixture(); value.resources.projects = []; value.resources.batches = [];
    expect(issues(value).map((issue) => issue.path)).toEqual(["/move_list/0/vision_project_id", "/move_list/0/source"]);
  });
  it("原计划错误与独立配置问题汇总且不返回成功值", () => {
    const value = fixture(); value.plan.move_list.push({ action: ActionType.Wait, seconds: 0.0001 });
    value.endpoint.speed_provider.params.slow_speed_ml_min = 3;
    const errors = issues(value);
    expect(errors).toContainEqual(expect.objectContaining({ path: "/move_list/1/seconds", code: "INVALID_PRECISION" }));
    expect(errors).toContainEqual(expect.objectContaining({ path: "/resources/projects/0/content/end_points/0/speed_provider/params/slow_speed_ml_min" }));
  });
  it("保留冻结输入，输出与输入及其他结果没有可变引用", () => {
    const value = fixture(); freeze(value.resources); freeze(value.plan);
    const first = run(value), second = run(value);
    if (!first.valid || !second.valid) throw new Error("有效资源被拒绝。");
    const writable = mutable(first.value.resources);
    if (!writable.valid) throw new Error("输出结构无效。");
    const project = writable.value.projects[0], model = writable.value.models[0];
    if (!project || !model) throw new Error("输出资源为空。");
    project.content.recording.recorder.gop = 0; model.input_size.width = 1;
    expect(value.project.content.recording.recorder.gop).toBe(30);
    expect(second.value.resources.projects[0]?.content.recording.recorder.gop).toBe(30);
    expect(value.model.input_size.width).toBe(224);
    expect(second.value.resources.models[0]?.input_size.width).toBe(224);
  });
});
