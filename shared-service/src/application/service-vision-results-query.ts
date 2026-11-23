import { ApiErrorCode, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { TaskLogsGetInputSchema, type TaskLogsGetInput } from "../../../contracts/src/task-log.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { SavedVisionResult, VisionResultsPage } from "../../../contracts/src/vision-result.js";
import { artifactFile, type SavedVisionArtifact, type VisionArtifactPage } from "../../../contracts/src/vision-artifact.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { ServiceQuery } from "./service-query.js";
import { pageBounds } from "./service-vision-model-query.js";

const validate = createValidator(TaskLogsGetInputSchema);
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

function publicItem({ binding, event_id, recorded_at, progress_seq, result, metering }: SavedVisionResult): VisionResultsPage["items"][number] {
  const { task_id, action_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
  const { endpoint_index, model_id, label_id, started_at, ended_at, samples, target_flow_ml_min, concentration_mol_l, outcome } = result;
  return { task_id, action_id, plan_revision, vision_project_id, vision_project_version, project_hash, event_id, recorded_at, progress_seq,
    result: { endpoint_index, model_id, label_id, started_at, ended_at, samples: structuredClone(samples), target_flow_ml_min, concentration_mol_l, outcome }, metering: { ...metering } };
}

type TaskDetail = ServiceOperation.VisionResultsGet | ServiceOperation.VisionArtifactsGet;
type Page<I> = Readonly<{ items: readonly I[]; next_cursor: string | null; pruned?: true }>;

function pageItems<R extends { event_id: string }, I>(options: ServiceApplicationOptions, principal: Principal, input: TaskLogsGetInput,
  operation: TaskDetail, rows: readonly R[], project: (row: R) => I, pruned: boolean): QueryResult<Page<I>> {
  const scope = JSON.stringify([operation, options.service_instance_id, principal.purpose, principal.credential_version, input.task_id, pruned, rows.at(-1)?.event_id]);
  const page = pageBounds(options.pagination, scope, input);
  if (page.status === QueryStatus.Rejected) return page;
  const { offset, end, next } = page.data;
  return { status: QueryStatus.Ok, data: { ...(pruned ? { pruned: true } : {}), items: rows.slice(offset, end).map(project), next_cursor: next(rows.length) } };
}

function taskPage<R extends { event_id: string }, I>(options: ServiceApplicationOptions, principal: Principal, input: TaskLogsGetInput,
  operation: TaskDetail, read: ((id: string) => readonly R[]) | undefined, project: (row: R) => I): QueryResult<Page<I>> {
  const denied = options.authorize(principal, ServiceCapability.TaskRead);
  if (denied) return { status: QueryStatus.Rejected, error: denied };
  const checked = validate(input);
  if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "任务详情查询参数无效。");
  const id = checked.value.task_id.toLowerCase(), { store } = options;
  const pruned = Boolean(store.readPrunedTask?.(id));
  if (!pruned && !store.readTask(id)) return rejected(ApiErrorCode.NotFound, "任务不存在。");
  const rows = pruned ? [] : read?.(id);
  if (!rows) return rejected(ApiErrorCode.StorageUnavailable, "任务详情读取尚未就绪。");
  return pageItems(options, principal, { ...checked.value, task_id: id }, operation, rows, project, pruned);
}

export class VisionResultsQuery extends ServiceQuery<ServiceOperation.VisionResultsGet> {
  override execute(principal: Principal, input: TaskLogsGetInput): QueryResult<VisionResultsPage> {
    return taskPage(this.options, principal, input, ServiceOperation.VisionResultsGet, this.options.vision_results, publicItem);
  }
}

function artifactItem({ binding, event_id, recorded_at, artifact }: SavedVisionArtifact): VisionArtifactPage["items"][number] {
  const { task_id, action_id, plan_revision, vision_project_id, vision_project_version, project_hash } = binding;
  return { task_id, action_id, plan_revision, vision_project_id, vision_project_version, project_hash, event_id, recorded_at, ...artifact, ...artifactFile(artifact) };
}

export class VisionArtifactsQuery extends ServiceQuery<ServiceOperation.VisionArtifactsGet> {
  override execute(principal: Principal, input: TaskLogsGetInput): QueryResult<VisionArtifactPage> {
    return taskPage(this.options, principal, input, ServiceOperation.VisionArtifactsGet, this.options.vision_artifacts, artifactItem);
  }
}
