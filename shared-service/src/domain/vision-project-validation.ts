export enum VisionResourceCode {
  DuplicateId = "DUPLICATE_ID",
  InvalidConfiguration = "INVALID_CONFIGURATION",
  OutOfRange = "OUT_OF_RANGE",
  InvalidPrecision = "INVALID_PRECISION",
  InvalidReference = "INVALID_REFERENCE",
  MissingConcentrationBasis = "MISSING_CONCENTRATION_BASIS",
  ConcentrationMismatch = "CONCENTRATION_MISMATCH",
}
import { ConcentrationUnit } from "../../../contracts/src/task-acceptance-resources.js";
import type { BatchConcentrationSnapshot, TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { createDefaultVisionRecording } from "../../../contracts/src/vision-project.js";
import type { VisionModelSnapshot, VisionProjectContent, VisionProjectInput, VisionProjectPreview, VisionProjectSnapshot, VisionRecording } from "../../../contracts/src/vision-project.js";
import type { SchemaIssue, ValidationResult } from "../../../contracts/src/validation.js";
import { NumericError, secondsToMs, volumeMlToNl } from "./numeric.js";

export function validateVisionResourceConfigurations(resources: TaskAcceptanceResources): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const add = (path: string, code: VisionResourceCode, message: string): void => { issues.push({ path, code, message }); };
  resources.models.forEach((model, index) => {
    const ids = new Set<string>(), classes = new Set<number>();
    model.labels.forEach((label, position) => {
      const path = `/resources/models/${index}/labels/${position}`;
      if (ids.has(label.label_id)) add(`${path}/label_id`, VisionResourceCode.DuplicateId, "同一模型的标签身份必须唯一。");
      if (classes.has(label.class_index)) add(`${path}/class_index`, VisionResourceCode.DuplicateId, "同一模型的类别索引必须唯一。");
      if (label.class_index !== position) add(`${path}/class_index`, VisionResourceCode.InvalidConfiguration, "标签必须按连续类别索引升序排列。");
      ids.add(label.label_id); classes.add(label.class_index);
    });
  });
  resources.projects.forEach((project, index) => issues.push(...validateProjectContent(project.content, `/resources/projects/${index}/content`)));
  return issues;
}

function validateProjectContent(content: VisionProjectContent, root: string): SchemaIssue[] {
  const issues: SchemaIssue[] = [], names = new Set<string>();
  const add = (path: string, code: VisionResourceCode, message: string): void => { issues.push({ path, code, message }); };
  content.end_points.forEach((endpoint, position) => {
    const path = `${root}/end_points/${position}`;
    if (names.has(endpoint.name)) add(`${path}/name`, VisionResourceCode.DuplicateId, "同一项目的终点名称必须唯一。");
    names.add(endpoint.name);
    try {
      if (secondsToMs(endpoint.end_point_hold_seconds) > BigInt(Number.MAX_SAFE_INTEGER)) {
        add(`${path}/end_point_hold_seconds`, VisionResourceCode.OutOfRange, "保持时长超出安全整数毫秒范围。");
      }
    } catch (error) {
      if (!(error instanceof NumericError)) throw error;
      add(`${path}/end_point_hold_seconds`, VisionResourceCode.InvalidPrecision, "保持时长必须能精确转换为整数毫秒。");
    }
    if (endpoint.sample_volume_ml !== null) {
      try { volumeMlToNl(endpoint.sample_volume_ml); }
      catch (error) {
        if (!(error instanceof NumericError)) throw error;
        add(`${path}/sample_volume_ml`, VisionResourceCode.InvalidPrecision, "样品体积必须能精确转换为整数纳升。");
      }
    }
    if (endpoint.speed_provider.params.slow_speed_ml_min > endpoint.speed_provider.params.fast_speed_ml_min) {
      add(`${path}/speed_provider/params/slow_speed_ml_min`, VisionResourceCode.InvalidConfiguration, "慢速不得超过快速。");
    }
  });
  return issues;
}

export function previewVisionProject(
  input: VisionProjectInput,
  models: readonly VisionModelSnapshot[],
  recordingDefaults: VisionRecording = createDefaultVisionRecording(),
): ValidationResult<VisionProjectPreview> {
  const content: VisionProjectContent = { ...input, notes: input.notes ?? null, concentration_basis: input.concentration_basis ?? null,
    ...(input.camera_id !== undefined && { camera_id: input.camera_id.toLowerCase() }),
    recording: { ...recordingDefaults, ...input.recording } };
  const issues = validateProjectContent(content, "");
  const indexed = new Map<string, VisionModelSnapshot | null>();
  for (const model of models) {
    const id = model.model_id.toLowerCase();
    indexed.set(id, indexed.has(id) ? null : model);
  }
  const model_ids = new Set<string>();
  content.end_points.forEach((endpoint, index) => {
    const model = indexed.get(endpoint.model_id.toLowerCase()), path = `/end_points/${index}`;
    if (!model) {
      issues.push({ path: `${path}/model_id`, code: VisionResourceCode.InvalidReference, message: "终点模型不存在或不唯一。" });
      return;
    }
    model_ids.add(model.model_id.toLowerCase());
    const labels = new Set(model.labels.map(label => label.label_id));
    if (!labels.has(endpoint.end_point_label_id)) issues.push({ path: `${path}/end_point_label_id`,
      code: VisionResourceCode.InvalidReference, message: "终点标签不属于指定模型。" });
    if (!labels.has(endpoint.speed_provider.params.critical_label_id)) issues.push({ path: `${path}/speed_provider/params/critical_label_id`,
      code: VisionResourceCode.InvalidReference, message: "临界标签不属于指定模型。" });
  });
  return issues.length > 0 ? { valid: false, issues } : { valid: true, value: { content, model_ids: [...model_ids] } };
}

export function validateProjectConcentration(
  project: VisionProjectSnapshot, batch: BatchConcentrationSnapshot, path: string,
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const { concentration_basis: basis, notes, end_points: endpoints } = project.content;
  if (basis !== null && (basis.batch_id !== batch.batch_id || basis.batch_version !== batch.version)) {
    issues.push({ path: `${path}/concentration_basis`, code: VisionResourceCode.InvalidReference, message: "浓度依据不适用于当前批次版本。" });
  }
  if (batch.concentration === null || batch.concentration.unit !== ConcentrationUnit.MolL) {
    if (!notes?.trim()) issues.push({ path: `${path}/notes`, code: VisionResourceCode.MissingConcentrationBasis, message: "项目必须保留换算或独立标定依据。" });
    if (basis === null) issues.push({ path: `${path}/concentration_basis`, code: VisionResourceCode.MissingConcentrationBasis, message: "项目必须声明依据适用的批次版本。" });
  } else {
    const concentration = batch.concentration.value;
    endpoints.forEach((endpoint, index) => {
      if (endpoint.titrator_concentration_mol_l !== concentration) issues.push({
        path: `${path}/end_points/${index}/titrator_concentration_mol_l`, code: VisionResourceCode.ConcentrationMismatch,
        message: "终点浓度与来源已知 mol/L 浓度不一致。",
      });
    });
  }
  return issues;
}
