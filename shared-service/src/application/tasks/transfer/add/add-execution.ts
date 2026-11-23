import type { DurableReceipt } from "../../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { DispenseExecutionRequest, DispenseExecutorOptions, DispenseFailureCode } from "../shared/index.js";
import type { CleanDriverFailure } from "../../cleaning/index.js";
import type { AddIntakeErrorCode, AddInspectionErrorCode } from "../../../actions/add/index.js";

export enum AddExecutionStatus { Succeeded = "succeeded", Waiting = "waiting", Paused = "paused", BoundaryPaused = "boundary_paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum AddExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
}
export type AddExecutionRequest = DispenseExecutionRequest<ActionType.Add>;
export type AddExecutorOptions = DispenseExecutorOptions;
export type AddExecutionFailure = AddExecutionCode | DispenseFailureCode | CleanDriverFailure | AddIntakeErrorCode | AddInspectionErrorCode;
export type AddExecutionResult = Readonly<{ status: AddExecutionStatus.Succeeded; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: AddExecutionStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: AddExecutionStatus.Paused; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: AddExecutionStatus.BoundaryPaused | AddExecutionStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: AddExecutionStatus.Rejected; code: AddExecutionCode.DriverBusy | AddExecutionCode.InvalidState }>
  | Readonly<{ status: AddExecutionStatus.Blocked; code: AddExecutionFailure }>;
export class AddExecutionError extends Error {
  constructor(readonly code: AddExecutionFailure) { super(code); this.name = "AddExecutionError"; }
}
export function requireAddExecution(condition: boolean, code: AddExecutionFailure = AddExecutionCode.InvalidState): asserts condition {
  if (!condition) throw new AddExecutionError(code);
}
