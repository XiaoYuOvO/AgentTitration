import { MotionMode } from "../../../contracts/src/device-results.js";
import type { DropwiseDispositionDraft } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteStatus, type Correlation } from "../../../contracts/src/journal.js";
import { ApiErrorCode, RequestStatus, type ApiError } from "../../../contracts/src/runtime.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { TitrationDispositionDraft } from "../../../contracts/src/titration-lifecycle-commit.js";
import { matchesPublishedEntity } from "../domain/published-entity.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import { error, executionError, requireManagement, taskView } from "./service-management-result.js";

type Draft = TitrationDispositionDraft | DropwiseDispositionDraft;
type Prepare = (device: SimulationDeviceEntity) => Draft;
type Publish = (task: SimulationTaskEntity) => void;
async function publishDisposition(options: ServiceApplicationOptions, epoch: number, draft: Draft, onPublished: Publish, authorized: () => boolean, permission: () => ApiError | null) {
  const { store } = options, task_id = draft.correlation.task_id;
  const result = await store.commit(draft, authorized);
  if (result.status === WriteStatus.Rejected) return executionError(task_id, RequestStatus.Failed, permission() ?? error(ApiErrorCode.TaskStateConflict, "任务或设备状态已变化。"));
  const current = store.peekTask?.(task_id) ?? store.readTask(task_id);
  if (result.status !== WriteStatus.Durable || result.receipt.storage_epoch !== epoch || !current || !matchesPublishedEntity(current, draft.changes[0].replacement))
    return executionError(task_id, RequestStatus.Unknown, error(ApiErrorCode.StorageUnavailable, "余液处置尚未确认。"));
  onPublished(current);
  return taskView(current);
}
export function prepareResidueConfirmation(options: ServiceApplicationOptions, task: SimulationTaskEntity, device: SimulationDeviceEntity,
  disposition: Draft["payload"]["disposition"], correlation: Correlation, permission: () => ApiError | null, prepare: Prepare, onPublished: Publish) {
  const task_id = task.entity_id, { store, confirm_residue_reference: confirm } = options, epoch = options.storage().storage_epoch;
  const position = disposition.syringe_position_steps;
  const refresh = device.value.resources.SYRINGE.position.value !== position || device.value.mode !== MotionMode.Idle;
  requireManagement(!refresh || confirm !== undefined, ApiErrorCode.PreconditionFailed, "注射泵参考校对不可用。");
  const authorized = () => {
    const storage = options.storage();
    return !options.shutdown_signal?.aborted && permission() === null && storage.writable && storage.storage_epoch === epoch
      && matchesPublishedEntity(store.peekTask?.(task_id) ?? store.readTask(task_id), task);
  };
  return async () => {
    if (!authorized()) return executionError(task_id, RequestStatus.Failed, error(ApiErrorCode.PermissionDenied, "当前恢复授权无效。"));
    if (options.context(task).device.version !== device.version) return executionError(task_id, RequestStatus.Failed, error(ApiErrorCode.TaskStateConflict, "设备状态已变化。"));
    if (refresh && confirm) {
      try { await confirm(position, task.value.snapshot.profile_version, correlation, authorized); }
      catch { return executionError(task_id, RequestStatus.Failed, error(ApiErrorCode.PreconditionFailed, "注射泵参考和运动许可尚未确认。")); }
    }
    const confirmed = options.context(task).device;
    if (!authorized() || confirmed.value.communication_generation !== device.value.communication_generation)
      return executionError(task_id, RequestStatus.Failed, error(ApiErrorCode.TaskStateConflict, "任务或通信状态已变化。"));
    return publishDisposition(options, epoch, prepare(confirmed), onPublished, authorized, permission);
  };
}
