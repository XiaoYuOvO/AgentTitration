import { pausedForTitrationReadiness } from "./tasks/titration/titration-readiness-control.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { ApiError, Principal, RequestContext } from "../../../contracts/src/runtime.js";
import { ServiceCapability } from "../../../contracts/src/service-requests.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationBudgetManagementInputSchema, TitrationManagementOperation } from "../../../contracts/src/titration-management.js";
import type { TitrationBudgetManagementInput, TitrationResumeInput } from "../../../contracts/src/titration-management.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TitrationResumeInputSchema } from "../../../contracts/src/vision-window-commit.js";
import type { ResumeVisionWindowIdentity } from "../../../contracts/src/vision-window-commit.js";
import type { TaskControlView } from "../../../contracts/src/task-control.js";
import { sameValue } from "../domain/collections.js";
import { AdmissionStatus } from "../ports/admission.js";
import type { AdmissionExecution, SerialCoordinator } from "../ports/admission.js";
import type { SimulationBusinessPort } from "../ports/storage.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { titrationResumeState } from "./actions/titration-resume-state.js";
import { prepareTitrationBudgetRevision } from "./tasks/titration/titration-budget-revision.js";
import type { ReadyTitrationRun } from "./tasks/titration/titration-run-driver.js";
import { TitrationStartStatus } from "./tasks/titration/titration-start-driver.js";
import type { TitrationStartResult } from "./tasks/titration/titration-start-driver.js";
import { previewAtomicBudgetRevision } from "./tasks/core/prepare-atomic-budget-revision.js";

const validateRevision = createValidator(TitrationBudgetManagementInputSchema);
const validateResume = createValidator(TitrationResumeInputSchema);
const error = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
const rejected = (failure: ApiError) => ({ status: AdmissionStatus.Rejected, request_registered: false, error: failure } as const);
function taskView({ value }: SimulationTaskEntity): AdmissionExecution<TaskControlView> {
  const { task_id, task_version, plan_revision, progress_seq, status } = value;
  return { status: RequestStatus.Succeeded, task_id, result: { task_id, task_version, plan_revision, progress_seq, status }, error: null };
}
function authority(context: RequestContext, operation_id: string): Pick<ResumeVisionWindowIdentity, "purpose" | "session_id" | "request_id" | "operation_id"> {
  const { purpose, session_id } = context.principal;
  if (purpose !== ClientPurpose.Mcp && purpose !== ClientPurpose.Management) throw new Error("任务管理权限不足。");
  return { purpose, session_id, request_id: context.request_id.toLowerCase(), operation_id };
}
type Driver = ReturnType<NonNullable<ServiceApplicationOptions["titration_factory"]>>;
type Launch = (driver: Driver, ready: ReadyTitrationRun, signal: AbortSignal) => void;
class ManagementError extends Error { constructor(readonly failure: ApiError) { super(failure.message); } }
function requireManagement(condition: boolean, code: ApiErrorCode, message: string): asserts condition {
  if (!condition) throw new ManagementError(error(code, message));
}
function executionError(task_id: string, status: RequestStatus.Failed | RequestStatus.Unknown, failure: ApiError): AdmissionExecution<TaskControlView> {
  return { status, task_id, result: null, error: failure };
}

export class ServiceTitrationManagement {
  constructor(private readonly options: ServiceApplicationOptions, private readonly serial: SerialCoordinator,
    private readonly driverStore: SimulationBusinessPort, private readonly canManage: (task_id: string) => boolean, private readonly launch: Launch) {}

  revise(context: RequestContext, input: TitrationBudgetManagementInput) {
    const checked = validateRevision(input);
    if (!checked.valid) return Promise.resolve(rejected(error(ApiErrorCode.InvalidRequest, "预算修订参数无效。")));
    const { resume_after_revision = false, ...revision } = checked.value;
    const request = this.normalized(revision), task_id = request.task_id;
    const { uuid, clock, store } = this.options;
    if (resume_after_revision) {
      return this.admitLaunch(context, TitrationManagementOperation.ReviseBudget, { ...request, resume_after_revision }, (task, driver) => {
        const identity = { ...authority(context, uuid()), commit_id: uuid(), dose_epoch: uuid(), new_pause_id: uuid(), now_ms: clock.now() };
        titrationResumeState(previewAtomicBudgetRevision({ task, device: this.options.context(task).device }, request, identity));
        return (signal, authorize) => driver.reviseAndResume(request, identity, signal, authorize);
      });
    }
    return this.admit(context, TitrationManagementOperation.ReviseBudget, request, task => {
      const draft = prepareTitrationBudgetRevision({ task, device: this.options.context(task).device }, request, {
        ...authority(context, uuid()), commit_id: uuid(), new_pause_id: uuid(), now_ms: clock.now(),
      });
      return async () => {
        const result = await store.commit(draft), persisted = store.readTask(task_id);
        if (result.status === WriteStatus.Rejected) return executionError(task_id, RequestStatus.Failed, error(ApiErrorCode.TaskStateConflict, "任务或设备状态已变化。"));
        if (result.status !== WriteStatus.Durable || !persisted || !sameValue(persisted, draft.changes[0].replacement))
          return executionError(task_id, RequestStatus.Unknown, error(ApiErrorCode.StorageUnavailable, "预算修订结果尚未确认。"));
        return taskView(persisted);
      };
    });
  }

  async resume(context: RequestContext, input: TitrationResumeInput) {
    const checked = validateResume(input);
    if (!checked.valid) return rejected(error(ApiErrorCode.InvalidRequest, "滴定恢复参数无效。"));
    const request = this.normalized(checked.value), { uuid, clock } = this.options;
    return this.admitLaunch(context, TitrationManagementOperation.Resume, request, (task, driver) => {
      if (!pausedForTitrationReadiness(task)) titrationResumeState({ task, device: this.options.context(task).device });
      const identity: ResumeVisionWindowIdentity = { ...authority(context, uuid()), commit_id: uuid(), dose_epoch: uuid(), now_ms: clock.now(), input: request };
      return (signal, authorize) => driver.resume(identity, signal, authorize);
    });
  }

  private async admitLaunch<Input extends TitrationResumeInput>(context: RequestContext, operation: TitrationManagementOperation, request: Input,
    prepare: (task: SimulationTaskEntity, driver: Driver) => (signal: AbortSignal, authorize: () => boolean) => Promise<TitrationStartResult>) {
    const { shutdown_signal, titration_factory } = this.options;
    const signal = shutdown_signal ?? new AbortController().signal;
    const deferred: { run?: () => void } = {};
    const result = await this.admit(context, operation, request, task => {
      requireManagement(titration_factory !== undefined, ApiErrorCode.TaskStateConflict, "滴定恢复不可用。");
      const control_signal = this.options.next_titration_control_signal?.();
      const wait_for_control = this.options.wait_for_device_control;
      const driver = titration_factory({ store: this.driverStore, serial: this.serial, snapshot: task.value.snapshot,
        ...(control_signal ? { control_signal } : {}), ...(wait_for_control ? { wait_for_control } : {}) });
      const start = prepare(task, driver);
      return async () => {
        try {
          const ready = await start(signal, () => this.permission(context.principal) === null && this.options.storage().writable);
          if (ready.status !== TitrationStartStatus.Ready) return executionError(task.entity_id, RequestStatus.Failed, error(ApiErrorCode.PreconditionFailed, "滴定恢复条件未满足。"));
          deferred.run = () => this.launch(driver, ready, signal);
          return taskView(ready.task);
        } catch {
          const uncertain = !this.options.storage().writable;
          return executionError(task.entity_id, uncertain ? RequestStatus.Unknown : RequestStatus.Failed,
            error(uncertain ? ApiErrorCode.StorageUnavailable : ApiErrorCode.PreconditionFailed, uncertain ? "滴定恢复结果尚未确认。" : "滴定恢复条件未满足。"));
        }
      };
    });
    deferred.run?.();
    return result;
  }

  private normalized<Input extends TitrationResumeInput>(input: Input): Input {
    return { ...input, task_id: input.task_id.toLowerCase(), pause_id: input.pause_id.toLowerCase() };
  }
  private permission(principal: Principal): ApiError | null {
    if (principal.purpose === ClientPurpose.Vision) return error(ApiErrorCode.PermissionDenied, "视觉用途无任务管理权限。");
    return this.options.authorize(principal, ServiceCapability.TaskManage) ?? this.options.validateCurrentIdentity(principal);
  }
  private requirePausedTask(input: TitrationResumeInput): SimulationTaskEntity {
    const task = this.options.store.readTask(input.task_id);
    requireManagement(task !== null, ApiErrorCode.TaskNotFound, "任务不存在。");
    requireManagement(task.value.task_version === input.expected_task_version && task.value.plan_revision === input.expected_plan_revision,
      ApiErrorCode.TaskVersionConflict, "任务版本或计划修订已变化。");
    requireManagement(this.canManage(input.task_id) && task.value.status === TaskStatus.Paused && task.value.progress?.action === ActionType.Titrate
      && task.value.pause?.pause_id === input.pause_id, ApiErrorCode.TaskStateConflict, "当前任务不接受滴定预算管理。");
    requireManagement(this.options.storage().writable, ApiErrorCode.StorageUnavailable, "权威存储当前不可写。");
    return task;
  }
  private admit<Input extends TitrationResumeInput>(context: RequestContext, operation: TitrationManagementOperation, input: Input,
    prepare: (task: SimulationTaskEntity) => () => Promise<AdmissionExecution<TaskControlView>>) {
    let execute: (() => Promise<AdmissionExecution<TaskControlView>>) | undefined;
    return this.serial.run(() => this.options.admission.admit<TaskControlView>({ context, operation, canonical_content: input, control_priority: true }, {
      validateCurrentIdentity: principal => this.permission(principal),
      check: () => {
        try { execute = prepare(this.requirePausedTask(input)); return null; }
        catch (failure) { return failure instanceof ManagementError ? failure.failure : error(ApiErrorCode.PreconditionFailed, "滴定预算管理条件未满足。"); }
      },
      execute: async () => {
        if (!execute) throw new Error("滴定预算管理候选缺失。");
        return execute();
      },
    }));
  }
}
