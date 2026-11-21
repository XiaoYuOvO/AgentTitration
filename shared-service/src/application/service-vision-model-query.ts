import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { Principal } from "../../../contracts/src/runtime.js";
import { QueryStatus, ServiceCapability, ServiceOperation } from "../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../../../contracts/src/vision-model-query.js";
import type { VisionModelGetInput, VisionModelListInput, VisionModelPage } from "../../../contracts/src/vision-model-query.js";
import type { VisionModelSnapshot } from "../../../contracts/src/vision-project.js";
import { ServiceQuery } from "./service-query.js";

const validateList = createValidator(VisionModelListInputSchema);
const validateGet = createValidator(VisionModelGetInputSchema);
const rejected = (code: ApiErrorCode, message: string): QueryResult<never> => ({ status: QueryStatus.Rejected, error: { code, message, details: null } });

export class VisionModelsListQuery extends ServiceQuery<ServiceOperation.VisionModelsList> {
  override execute(principal: Principal, input: VisionModelListInput): QueryResult<VisionModelPage> {
    const denied = this.options.authorize(principal, ServiceCapability.TaskRead);
    if (denied) return { status: QueryStatus.Rejected, error: denied };
    const checked = validateList(input);
    if (!checked.valid) return rejected(ApiErrorCode.InvalidRequest, "模型目录参数无效。");
    const pagination = this.options.pagination;
    if (!pagination) return rejected(ApiErrorCode.InvalidConfiguration, "模型目录分页不可用。");
    const { limit = pagination.page_default, cursor } = checked.value;
    if (limit > pagination.page_max) return rejected(ApiErrorCode.InvalidRequest, "模型目录页条数超出允许范围。");
    const scope = JSON.stringify([ServiceOperation.VisionModelsList, this.options.service_instance_id, principal.purpose, principal.credential_version]);
    const offset = cursor === undefined ? 0 : pagination.cursor.decode(scope, cursor);
    if (offset === null) return rejected(ApiErrorCode.InvalidRequest, "模型目录游标无效或已失效。");
    const { models } = this.options.resources().resources;
    const end = offset + limit;
    const items = models.slice(offset, end).map(({ labels, ...model }) => ({ ...model, label_count: labels.length }));
    return { status: QueryStatus.Ok, data: { items, next_cursor: end < models.length ? pagination.cursor.encode(scope, end) : null } };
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
    return model ? { status: QueryStatus.Ok, data: model } : rejected(ApiErrorCode.NotFound, "模型不存在。");
  }
}
