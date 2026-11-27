export enum AcceptanceResourceCode {
  DuplicateId = "DUPLICATE_ID",
  InvalidReference = "INVALID_REFERENCE",
}
import { ActionType } from "../../../contracts/src/plan.js";
import type { DeepReadonly } from "../../../contracts/src/common.js";
import type { Plan } from "../../../contracts/src/plan.js";
import type { PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { PlanLimits } from "../../../contracts/src/snapshot-validation.js";
import type { BatchConcentrationSnapshot, TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import type { SchemaIssue, ValidationResult } from "../../../contracts/src/validation.js";
import type { VisionModelSnapshot, VisionProjectSnapshot } from "../../../contracts/src/vision-project.js";
import { analyzeSimulationPlan } from "./plan-analysis.js";
import { validateProjectConcentration, validateVisionResourceConfigurations } from "./vision-project-validation.js";

export type TaskResourcesAnalysis = Readonly<{ analysis: PlanAnalysis; resources: TaskAcceptanceResources }>;
type Entry<T> = Readonly<{ value: T; index: number }>;
const projectKey = (id: string, version: number): string => `${id}/${version}`;

function uniqueIndex<T>(
  values: readonly T[], keyOf: (value: T) => string, path: string, field: string, issues: SchemaIssue[],
): Map<string, Entry<T> | null> {
  const index = new Map<string, Entry<T> | null>();
  values.forEach((value, position) => {
    const key = keyOf(value);
    if (index.has(key)) {
      index.set(key, null);
      issues.push({ path: `${path}/${position}/${field}`, code: AcceptanceResourceCode.DuplicateId, message: "资源身份必须唯一。" });
    } else index.set(key, { value, index: position });
  });
  return index;
}

export function analyzeTaskAcceptanceResources(
  plan: DeepReadonly<Plan>, snapshot: SimulationSnapshot, resources: TaskAcceptanceResources, limits: PlanLimits,
  collectLiquids?: (actions: PlanAnalysis["liquid_actions"]) => void,
): ValidationResult<TaskResourcesAnalysis> {
  let knownLiquids: PlanAnalysis["liquid_actions"] = [];
  const analyzed = analyzeSimulationPlan(plan, snapshot, limits, actions => { knownLiquids = actions; collectLiquids?.(actions); });
  const issues = validateVisionResourceConfigurations(resources);
  if (!analyzed.valid) issues.unshift(...analyzed.issues);
  const projects = uniqueIndex(resources.projects, (item) => projectKey(item.vision_project_id, item.vision_project_version),
    "/resources/projects", "vision_project_id", issues);
  const models = uniqueIndex(resources.models, (item) => item.model_id.toLowerCase(), "/resources/models", "model_id", issues);
  const batches = uniqueIndex(resources.batches, (item) => item.batch_id, "/resources/batches", "batch_id", issues);
  const knownProjectIds = new Set(resources.projects.map((project) => project.vision_project_id));
  const selectedProjects = new Map<string, VisionProjectSnapshot>();
  const selectedModels = new Map<string, VisionModelSnapshot>();
  const selectedBatches = new Map<string, BatchConcentrationSnapshot>();
  const labels = new Map<string, Set<string>>();
  for (const entry of models.values()) if (entry) {
    labels.set(entry.value.model_id, new Set(entry.value.labels.map((label) => label.label_id)));
  }
  const liquids = new Map(knownLiquids.map(item => [item.action_index, item] as const));
  plan.move_list.forEach((action, actionIndex) => {
    if (action.action !== ActionType.Titrate) return;
    const key = projectKey(action.vision_project_id, action.vision_project_version);
    const project = projects.get(key);
    if (!project) {
      const field = knownProjectIds.has(action.vision_project_id) ? "vision_project_version" : "vision_project_id";
      issues.push({ path: `/move_list/${actionIndex}/${field}`, code: AcceptanceResourceCode.InvalidReference, message: "固定项目版本不存在或不唯一。" });
    } else if (!selectedProjects.has(key)) {
      selectedProjects.set(key, project.value);
      project.value.content.end_points.forEach((endpoint, endpointIndex) => {
        const path = `/resources/projects/${project.index}/content/end_points/${endpointIndex}`;
        const model = models.get(endpoint.model_id.toLowerCase());
        if (!model) {
          issues.push({ path: `${path}/model_id`, code: AcceptanceResourceCode.InvalidReference, message: "终点模型不存在或不唯一。" });
          return;
        }
        selectedModels.set(model.value.model_id, model.value);
        const members = labels.get(model.value.model_id);
        if (!members?.has(endpoint.end_point_label_id)) issues.push({
          path: `${path}/end_point_label_id`, code: AcceptanceResourceCode.InvalidReference, message: "终点标签不属于指定模型。",
        });
        if (!members?.has(endpoint.speed_provider.params.critical_label_id)) issues.push({
          path: `${path}/speed_provider/params/critical_label_id`, code: AcceptanceResourceCode.InvalidReference, message: "临界标签不属于指定模型。",
        });
      });
    }
    const liquid = liquids.get(actionIndex);
    if (!liquid || liquid.action !== ActionType.Titrate) return;
    const batch = batches.get(liquid.batch_id);
    if (!batch) {
      issues.push({ path: `/move_list/${actionIndex}/source`, code: AcceptanceResourceCode.InvalidReference, message: "滴定来源批次不存在或不唯一。" });
    } else {
      selectedBatches.set(batch.value.batch_id, batch.value);
      if (project) issues.push(...validateProjectConcentration(project.value, batch.value,
        `/resources/projects/${project.index}/content`));
    }
  });
  if (!analyzed.valid || issues.length > 0) return { valid: false, issues };
  return { valid: true, value: {
    analysis: analyzed.value,
    resources: {
      schema_version: 1,
      projects: [...selectedProjects.values()].map((value) => structuredClone(value)),
      models: [...selectedModels.values()].map((value) => structuredClone(value)),
      batches: [...selectedBatches.values()].map((value) => structuredClone(value)),
    },
  } };
}
