import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import type { WaterDispenseExecutorOptions, WaterDispenseFailureCode } from "./water-dispense-execution.js";
import type { CleanDriverFailure } from "../cleaning/clean-driver-execution.js";
import type { AddIntakeErrorCode } from "./add-intake-context.js";
import type { AddInspectionErrorCode } from "../../actions/add-inspection-context.js";

export enum AddExecutionStatus { Succeeded = "succeeded", Waiting = "waiting", Paused = "paused", BoundaryPaused = "boundary_paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum AddExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
}
export type AddExecutionRequest = DispenseExecutionRequest<ActionType.Add>;
export type AddExecutorOptions = WaterDispenseExecutorOptions;
export type AddExecutionFailure = AddExecutionCode | WaterDispenseFailureCode | CleanDriverFailure | AddIntakeErrorCode | AddInspectionErrorCode;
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
