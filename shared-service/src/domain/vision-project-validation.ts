import type { BatchConcentrationSnapshot, TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import type { VisionProjectSnapshot } from "../../../contracts/src/vision-project.js";
import type { SchemaIssue } from "../../../contracts/src/validation.js";
import { NumericError, secondsToMs, volumeMlToNl } from "./numeric.js";

export function validateVisionResourceConfigurations(resources: TaskAcceptanceResources): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const add = (path: string, code: string, message: string): void => { issues.push({ path, code, message }); };
  resources.models.forEach((model, index) => {
    const ids = new Set<string>(), classes = new Set<number>();
    model.labels.forEach((label, position) => {
      const path = `/resources/models/${index}/labels/${position}`;
      if (ids.has(label.label_id)) add(`${path}/label_id`, "DUPLICATE_ID", "同一模型的标签身份必须唯一。");
      if (classes.has(label.class_index)) add(`${path}/class_index`, "DUPLICATE_ID", "同一模型的类别索引必须唯一。");
      if (label.class_index !== position) add(`${path}/class_index`, "INVALID_CONFIGURATION", "标签必须按连续类别索引升序排列。");
      ids.add(label.label_id); classes.add(label.class_index);
    });
  });
  resources.projects.forEach((project, index) => {
    const names = new Set<string>();
    project.content.end_points.forEach((endpoint, position) => {
      const path = `/resources/projects/${index}/content/end_points/${position}`;
      if (names.has(endpoint.name)) add(`${path}/name`, "DUPLICATE_ID", "同一项目的终点名称必须唯一。");
      names.add(endpoint.name);
      try {
        if (secondsToMs(endpoint.end_point_hold_seconds) > BigInt(Number.MAX_SAFE_INTEGER)) {
          add(`${path}/end_point_hold_seconds`, "OUT_OF_RANGE", "保持时长超出安全整数毫秒范围。");
        }
      } catch (error) {
        if (!(error instanceof NumericError)) throw error;
        add(`${path}/end_point_hold_seconds`, "INVALID_PRECISION", "保持时长必须能精确转换为整数毫秒。");
      }
      if (endpoint.sample_volume_ml !== null) {
        try { volumeMlToNl(endpoint.sample_volume_ml); }
        catch (error) {
          if (!(error instanceof NumericError)) throw error;
          add(`${path}/sample_volume_ml`, "INVALID_PRECISION", "样品体积必须能精确转换为整数纳升。");
        }
      }
      if (endpoint.speed_provider.params.slow_speed_ml_min > endpoint.speed_provider.params.fast_speed_ml_min) {
        add(`${path}/speed_provider/params/slow_speed_ml_min`, "INVALID_CONFIGURATION", "慢速不得超过快速。");
      }
    });
  });
  return issues;
}

export function validateProjectConcentration(
  project: VisionProjectSnapshot, batch: BatchConcentrationSnapshot, path: string,
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const { concentration_basis: basis, notes, end_points: endpoints } = project.content;
  if (basis !== null && (basis.batch_id !== batch.batch_id || basis.batch_version !== batch.version)) {
    issues.push({ path: `${path}/concentration_basis`, code: "INVALID_REFERENCE", message: "浓度依据不适用于当前批次版本。" });
  }
  if (batch.concentration === null || batch.concentration.unit !== "mol/L") {
    if (!notes?.trim()) issues.push({ path: `${path}/notes`, code: "MISSING_CONCENTRATION_BASIS", message: "项目必须保留换算或独立标定依据。" });
    if (basis === null) issues.push({ path: `${path}/concentration_basis`, code: "MISSING_CONCENTRATION_BASIS", message: "项目必须声明依据适用的批次版本。" });
  } else {
    const concentration = batch.concentration.value;
    endpoints.forEach((endpoint, index) => {
      if (endpoint.titrator_concentration_mol_l !== concentration) issues.push({
        path: `${path}/end_points/${index}/titrator_concentration_mol_l`, code: "CONCENTRATION_MISMATCH",
        message: "终点浓度与来源已知 mol/L 浓度不一致。",
      });
    });
  }
  return issues;
}
