import { describe, expect, it } from "vitest";
import {
  BatchConcentrationSnapshotSchema, TaskAcceptanceResourcesSchema, createEmptyTaskAcceptanceResources,
} from "../../contracts/src/task-acceptance-resources.js";
import {
  VisionProjectInputSchema, VisionProjectContentSchema, VisionModelSnapshotSchema,
  VisionRecorderSchema, createDefaultVisionRecording,
} from "../../contracts/src/vision-project.js";
import { createValidator } from "../../contracts/src/validation.js";
import { createAcceptanceResourcesFixture } from "../../shared-service/tests/fixtures/acceptance-resources.js";

const resourcesValid = createValidator(TaskAcceptanceResourcesSchema);
const inputValid = createValidator(VisionProjectInputSchema);
const contentValid = createValidator(VisionProjectContentSchema);
const modelValid = createValidator(VisionModelSnapshotSchema);
const batchValid = createValidator(BatchConcentrationSnapshotSchema);
const recorderValid = createValidator(VisionRecorderSchema);

function fixture() {
  const resources = createAcceptanceResourcesFixture();
  const project = resources.projects[0];
  const model = resources.models[0];
  const batch = resources.batches[0];
  if (!project || !model || !batch) throw new Error("资源夹具缺少记录。");
  return { resources, project, model, batch };
}

describe("视觉项目与受理资源公共结构", () => {
  it("接受完整项目、非UUID标签、命名颜色及自定义模型类型", () => {
    const { resources } = fixture();
    expect(resourcesValid(resources).valid).toBe(true);
  });

  it("输入可省略留存与说明，固定内容必须展开", () => {
    const { project } = fixture();
    const input = { schema_version: 1, name: "项目", end_points: project.content.end_points };
    expect(inputValid(input).valid).toBe(true);
    expect(inputValid({ ...input, recording: { save_video: false } }).valid).toBe(true);
    expect(contentValid(input).valid).toBe(false);
    expect(input).not.toHaveProperty("recording");
  });

  it("默认留存与空资源包每次返回独立对象", () => {
    const first = createDefaultVisionRecording();
    const second = createDefaultVisionRecording();
    expect(first).toEqual({
      save_video: true, save_images: false, image_interval_frames: 10,
      recorder: { codec: "libx265", preset: "slow", gop: 30, bitrate_kb: 5000 },
    });
    expect(first).not.toBe(second);
    expect(first.recorder).not.toBe(second.recorder);
    const empty = createEmptyTaskAcceptanceResources();
    const other = createEmptyTaskAcceptanceResources();
    expect(resourcesValid(empty).valid).toBe(true);
    for (const key of ["projects", "models", "batches"] as const) expect(empty[key]).not.toBe(other[key]);
  });

  it.each(["projects", "models", "batches"] as const)("拒绝%s记录的额外字段", (key) => {
    const { resources } = fixture();
    const item = resources[key][0];
    if (!item) throw new Error("资源夹具为空。");
    expect(resourcesValid({ ...resources, [key]: [{ ...item, path: "outside" }] }).valid).toBe(false);
  });

  it.each(["name", "model_type"] as const)("拒绝空白模型%s", (key) => {
    const { model } = fixture();
    expect(modelValid({ ...model, [key]: " \n" }).valid).toBe(false);
  });

  it.each([0, -1, 1.5, 2147483648, Infinity])("拒绝非法输入宽度%s", (width) => {
    const { model } = fixture();
    expect(modelValid({ ...model, input_size: { ...model.input_size, width } }).valid).toBe(false);
  });

  it.each(["mol/L", "mmol/L", "mol/mL", "g/L", "mg/mL", "percent_mass", "percent_volume", "percent_mass_volume"])(
    "支持浓度单位%s及已知0", (unit) => {
      const { batch } = fixture();
      expect(batchValid({ ...batch, concentration: { value: 0, unit } }).valid).toBe(true);
      expect(batchValid({ ...batch, concentration: { value: -1, unit } }).valid).toBe(false);
    },
  );

  it.each(["percent_mass", "percent_volume", "percent_mass_volume"])("限制%s上界为100", (unit) => {
    const { batch } = fixture();
    expect(batchValid({ ...batch, concentration: { value: 100, unit } }).valid).toBe(true);
    expect(batchValid({ ...batch, concentration: { value: 100.001, unit } }).valid).toBe(false);
  });

  it("未知浓度保留null，拒绝无单位和非有限值", () => {
    const { batch } = fixture();
    expect(batchValid({ ...batch, concentration: null }).valid).toBe(true);
    for (const concentration of [{ value: 1 }, { value: NaN, unit: "mol/L" }, { value: Infinity, unit: "mol/L" }]) {
      expect(batchValid({ ...batch, concentration }).valid).toBe(false);
    }
  });

  it("录制参数保留GOP0及安全乘法上界", () => {
    const defaults = createDefaultVisionRecording().recorder;
    expect(recorderValid({ ...defaults, gop: 0, bitrate_kb: 2097151 }).valid).toBe(true);
    for (const input of [
      { ...defaults, gop: -1 }, { ...defaults, gop: 2147483648 }, { ...defaults, bitrate_kb: 2097152 },
      { ...defaults, bitrate_kb: 0 }, { ...defaults, codec: "shell" }, { ...defaults, preset: "unknown" },
    ]) expect(recorderValid(input).valid).toBe(false);
  });

  it("拒绝新增预吸液字段、非法阈值和Critical时长", () => {
    const { project } = fixture();
    const endPoint = project.content.end_points[0];
    if (!endPoint) throw new Error("资源夹具缺少终点。");
    expect(contentValid({ ...project.content, DrainFirst: true }).valid).toBe(false);
    for (const end_point_threshold of [0, 1.01, Infinity]) {
      expect(contentValid({ ...project.content, end_points: [{ ...endPoint, end_point_threshold }] }).valid).toBe(false);
    }
    for (const step_time_seconds of [1, 2.5, 2147483648]) {
      const speed_provider = { ...endPoint.speed_provider, params: { ...endPoint.speed_provider.params, step_time_seconds } };
      expect(contentValid({ ...project.content, end_points: [{ ...endPoint, speed_provider }] }).valid).toBe(false);
    }
  });
});
