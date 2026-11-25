import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus, type WriteResult } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { ApiError, RequestContext } from "../../../contracts/src/runtime.js";
import { ServiceCapability } from "../../../contracts/src/service-requests.js";
import { createValidator, type ValidationResult } from "../../../contracts/src/validation.js";
import { VisionProjectCreateInputSchema, VisionProjectVersionInputSchema, VisionProjectWriteOperation } from "../../../contracts/src/vision-project-create.js";
import type { VisionProjectCreated, VisionProjectCreateInput, VisionProjectSaved, VisionProjectVersionInput, VisionProjectParent } from "../../../contracts/src/vision-project-create.js";
import { previewVisionProject } from "../domain/vision-project-validation.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionResult, SerialCoordinator } from "../ports/admission.js";
import type { ServiceApplicationOptions } from "./service-application.js";

import type { VisionProjectCreateCommand, VisionProjectWritePort } from "../ports/vision-projects.js";

const validate = createValidator(VisionProjectCreateInputSchema), validateVersion = createValidator(VisionProjectVersionInputSchema);
const error = (code: ApiErrorCode, message: string, details: ApiError["details"] = null): ApiError => ({ code, message, details });
const rejection = (error: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error } as const);
const unavailable = () => error(ApiErrorCode.StorageUnavailable, "视觉项目存储当前不可写。");

export class ServiceVisionProjectCreation {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator) {}

  execute(context: RequestContext, input: VisionProjectCreateInput): Promise<AdmissionResult<VisionProjectCreated>> {
    return this.save(context, VisionProjectWriteOperation.Create, validate(input), () => null, (store, command, ready) => store.create(command, ready));
  }

  newVersion(context: RequestContext, input: VisionProjectVersionInput): Promise<AdmissionResult<VisionProjectSaved>> {
    const checked = validateVersion(input);
    if (!checked.valid) return Promise.resolve(rejection(error(ApiErrorCode.ValidationFailed, "视觉项目版本参数无效。", checked.issues)));
    const id = checked.value.vision_project_id.toLowerCase(), normalized = { ...checked.value, vision_project_id: id };
    let parent: VisionProjectParent;
    return this.save(context, VisionProjectWriteOperation.NewVersion, { valid: true, value: normalized }, store => {
      const current = store.latest(id);
      if (!current) return error(ApiErrorCode.NotFound, "视觉项目不存在。");
      if (current.version !== normalized.expected_project_version) return error(ApiErrorCode.PreconditionFailed, "视觉项目最新版本已改变。", { current_version: current.version });
      if (!Number.isSafeInteger(current.version + 1)) return error(ApiErrorCode.PreconditionFailed, "视觉项目版本已达上限。");
      parent = current;
      return null;
    }, (store, command, ready) => store.newVersion(command, id, parent, ready));
  }

  private save<T extends VisionProjectSaved>(context: RequestContext, operation: VisionProjectWriteOperation, checked: ValidationResult<VisionProjectCreateInput>,
    precondition: (store: VisionProjectWritePort) => ApiError | null,
    persist: (store: VisionProjectWritePort, command: VisionProjectCreateCommand, ready: () => boolean) => Promise<{ result: WriteResult; project: T }>): Promise<AdmissionResult<T>> {
    const purpose = context.principal.purpose;
    if (purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) {
      return Promise.resolve(rejection(error(ApiErrorCode.PermissionDenied, "当前用途不能创建视觉项目。")));
    }
    const store = this.options.vision_projects;
    if (!store) return Promise.resolve(rejection(unavailable()));
    if (!checked.valid) return Promise.resolve(rejection(error(ApiErrorCode.ValidationFailed, "视觉项目配置无效。", checked.issues)));
    const ready = () => this.options.validateCurrentIdentity(context.principal) ?? this.options.authorize(context.principal, ServiceCapability.DataEdit)
      ?? (this.options.storage().writable ? null : unavailable());
    const { project, reason, authorization_source } = checked.value;
    const cameraAllowed = () => !project.camera_id || this.options.cameras?.reference(project.camera_id, purpose) === true;
    return this.serial.run(() => this.options.admission.admit<T>({ context, operation,
      canonical_content: checked.value, control_priority: false }, {
      validateCurrentIdentity: this.options.validateCurrentIdentity,
      check: () => ready() ?? (cameraAllowed() ? precondition(store) : error(ApiErrorCode.NotFound, "当前用途无法引用该摄像头。")),
      execute: async () => {
        const preview = previewVisionProject(project, this.options.resources().resources.models, this.options.recording_defaults?.());
        if (!preview.valid) return { status: RequestStatus.Failed, task_id: null, result: null,
          error: error(ApiErrorCode.ValidationFailed, "视觉项目配置无效。", preview.issues) };
        const { result, project: saved } = await persist(store, { purpose, request_id: context.request_id.toLowerCase(),
          content: preview.value.content, reason, authorization_source }, () => ready() === null && cameraAllowed());
        if (result.status === WriteStatus.Durable) return { status: RequestStatus.Succeeded, task_id: null, result: saved, error: null };
        return { status: result.status === WriteStatus.StorageFault ? RequestStatus.Unknown : RequestStatus.Failed,
          task_id: null, result: null, error: unavailable() };
      },
    }));
  }
}
