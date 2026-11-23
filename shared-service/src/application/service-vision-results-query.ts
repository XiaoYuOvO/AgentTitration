import { ApiErrorCode, type Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation, type QueryResult } from "../../../contracts/src/service-requests.js";
import { TaskLogsGetInputSchema, type TaskLogsGetInput } from "../../../contracts/src/task-log.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { SavedVisionResult, VisionResultsPage } from "../../../contracts/src/vision-result.js";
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

export class VisionResultsQuery extends ServiceQuery<ServiceOperation.VisionResultsGet> {
  override execute(principal: Principal, input: TaskLogsGetInput): QueryResult<VisionResultsPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validate(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "视觉结果查询参数无效。");
    const id = checked.value.task_id.toLowerCase(), { store } = this.options;
    const pruned = Boolean(store.readPrunedTask?.(id));
    if (!pruned && !store.readTask(id)) return rejected(ApiErrorCode.NotFound, "任务不存在。");
    const rows = pruned ? [] : this.options.vision_results?.(id);
    if (!rows) return rejected(ApiErrorCode.StorageUnavailable, "视觉结果读取尚未就绪。");
    return this.page(principal, { ...checked.value, task_id: id }, rows, pruned);
  }

  private page(principal: Principal, input: TaskLogsGetInput, rows: readonly SavedVisionResult[], pruned: boolean): QueryResult<VisionResultsPage> {
    const scope = JSON.stringify([ServiceOperation.VisionResultsGet, this.options.service_instance_id, principal.purpose, principal.credential_version, input.task_id, pruned, rows.at(-1)?.event_id]);
    const page = pageBounds(this.options.pagination, scope, input);
    if (page.status === QueryStatus.Rejected) return page;
    const { offset, end, next } = page.data;
    return { status: QueryStatus.Ok, data: { ...(pruned ? { pruned: true } : {}), items: rows.slice(offset, end).map(publicItem), next_cursor: next(rows.length) } };
  }
}
