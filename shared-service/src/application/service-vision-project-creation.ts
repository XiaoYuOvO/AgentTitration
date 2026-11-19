import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { ApiError, RequestContext } from "../../../contracts/src/runtime.js";
import { ServiceCapability } from "../../../contracts/src/service-requests.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionProjectCreateInputSchema, VisionProjectWriteOperation } from "../../../contracts/src/vision-project-create.js";
import type { VisionProjectCreated, VisionProjectCreateInput } from "../../../contracts/src/vision-project-create.js";
import { previewVisionProject } from "../domain/vision-project-validation.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionResult, SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";

const validate = createValidator(VisionProjectCreateInputSchema);
const error = (code: ApiErrorCode, message: string, details: ApiError["details"] = null): ApiError => ({ code, message, details });
const rejection = (error: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error } as const);
const unavailable = () => error(ApiErrorCode.StorageUnavailable, "视觉项目存储当前不可写。");

export class ServiceVisionProjectCreation {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator) {}

  execute(context: RequestContext, input: VisionProjectCreateInput): Promise<AdmissionResult<VisionProjectCreated>> {
    const purpose = context.principal.purpose;
    if (purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) {
      return Promise.resolve(rejection(error(ApiErrorCode.PermissionDenied, "当前用途不能创建视觉项目。")));
    }
    const store = this.options.vision_projects, checked = validate(input);
    if (!store) return Promise.resolve(rejection(unavailable()));
    if (!checked.valid) return Promise.resolve(rejection(error(ApiErrorCode.ValidationFailed, "视觉项目配置无效。", checked.issues)));
    const ready = () => this.options.authorize(context.principal, ServiceCapability.DataEdit)
      ?? (this.options.storage().writable ? null : unavailable());
    const { project, reason, authorization_source } = checked.value;
    return this.serial.run(() => this.options.admission.admit<VisionProjectCreated>({ context, operation: VisionProjectWriteOperation.Create,
      canonical_content: checked.value, control_priority: false }, {
      validateCurrentIdentity: this.options.validateCurrentIdentity,
      check: ready,
      execute: async () => {
        const preview = previewVisionProject(project, this.options.resources().resources.models);
        if (!preview.valid) return { status: RequestStatus.Failed, task_id: null, result: null,
          error: error(ApiErrorCode.ValidationFailed, "视觉项目配置无效。", preview.issues) };
        const { result, project: saved } = await store.create({ purpose, request_id: context.request_id.toLowerCase(),
          content: preview.value.content, reason, authorization_source }, () => ready() === null);
        if (result.status === WriteStatus.Durable) return { status: RequestStatus.Succeeded, task_id: null, result: saved, error: null };
        return { status: result.status === WriteStatus.StorageFault ? RequestStatus.Unknown : RequestStatus.Failed,
          task_id: null, result: null, error: unavailable() };
      },
    }));
  }
}
