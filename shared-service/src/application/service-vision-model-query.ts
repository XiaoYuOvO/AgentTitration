import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../../../contracts/src/vision-model-query.js";
import type { VisionModelGetInput, VisionModelListInput, VisionModelPage } from "../../../contracts/src/vision-model-query.js";
import type { VisionProjectListInput, VisionProjectPage } from "../../../contracts/src/vision-project-query.js";
import type { LayoutQueryOptions } from "./service-layout-query.js";
import type { VisionProjectSnapshot, VisionModelSnapshot } from "../../../contracts/src/vision-project.js";
import { ServiceQuery } from "./service-query.js";

const validateList = createValidator(VisionModelListInputSchema);
const validateGet = createValidator(VisionModelGetInputSchema);
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

export function pageBounds(pagination: LayoutQueryOptions | undefined, scope: string, input: VisionModelListInput) {
  if (!pagination) return rejected(ApiErrorCode.InvalidConfiguration, "分页不可用。");
  const { limit = pagination.page_default, cursor } = input;
  if (limit > pagination.page_max) return rejected(ApiErrorCode.InvalidRequest, "页条数超出允许范围。");
  const offset = cursor === undefined ? 0 : pagination.cursor.decode(scope, cursor);
  if (offset === null) return rejected(ApiErrorCode.InvalidRequest, "分页游标无效或已失效。");
  const end = offset + limit;
  return { status: QueryStatus.Ok, data: { offset, end, next: (length: number) => end < length ? pagination.cursor.encode(scope, end) : null } } as const;
}

export class VisionProjectsListQuery extends ServiceQuery<ServiceOperation.VisionProjectsList> {
  override execute(principal: Principal, input: VisionProjectListInput): QueryResult<VisionProjectPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateList(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "项目目录参数无效。");
    const latest = new Map<string, VisionProjectSnapshot>();
    for (const project of this.options.resources().resources.projects) {
      const id = project.vision_project_id.toLowerCase(), previous = latest.get(id);
      if (!previous || previous.vision_project_version < project.vision_project_version) latest.set(id, project);
    }
    const rows = [...latest.values()], scope = JSON.stringify([ServiceOperation.VisionProjectsList, this.options.service_instance_id,
      principal.purpose, principal.credential_version, rows.map(row => [row.vision_project_id, row.vision_project_version, row.content_hash])]);
    const page = pageBounds(this.options.pagination, scope, checked.value);
    if (page.status === QueryStatus.Rejected) return page;
    const { offset, end, next } = page.data;
    const items = rows.slice(offset, end).map(({ content, ...identity }) => ({ ...identity, name: content.name, end_point_count: content.end_points.length }));
    return { status: QueryStatus.Ok, data: { items, next_cursor: next(rows.length) } };
  }
}

export class VisionModelsListQuery extends ServiceQuery<ServiceOperation.VisionModelsList> {
  override execute(principal: Principal, input: VisionModelListInput): QueryResult<VisionModelPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateList(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "模型目录参数无效。");
    const scope = JSON.stringify([ServiceOperation.VisionModelsList, this.options.service_instance_id, principal.purpose, principal.credential_version]);
    const page = pageBounds(this.options.pagination, scope, checked.value);
    if (page.status === QueryStatus.Rejected) return page;
    const { offset, end, next } = page.data, { models } = this.options.resources().resources;
    const items = models.slice(offset, end).map(({ labels, ...model }) => ({ ...model, model_id: model.model_id.toLowerCase(), label_count: labels.length }));
    return { status: QueryStatus.Ok, data: { items, next_cursor: next(models.length) } };
  }
}

export class VisionModelGetQuery extends ServiceQuery<ServiceOperation.VisionModelGet> {
  override execute(principal: Principal, input: VisionModelGetInput): QueryResult<VisionModelSnapshot> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateGet(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "模型标识无效。");
    const modelId = checked.value.model_id.toLowerCase();
    const models = this.options.resources().resources.models.filter(item => item.model_id.toLowerCase() === modelId);
    if (models.length > 1) return rejected(ApiErrorCode.InvalidConfiguration, "模型标识存在重复记录。");
    const model = models[0];
    return model ? { status: QueryStatus.Ok, data: { ...model, model_id: modelId } } : rejected(ApiErrorCode.NotFound, "模型不存在。");
  }
}
