import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";
import type { DropwiseDispenseFailure } from "./dropwise-dispense-execution.js";
import type { DropwiseIntakeErrorCode } from "./dropwise-intake-context.js";
import type { CleanDriverFailure } from "../cleaning/clean-driver-execution.js";
import type { DropwiseInspectionErrorCode } from "../../actions/dropwise-inspection-context.js";

export enum DropwiseExecutionStatus { Succeeded = "succeeded", Waiting = "waiting", Paused = "paused", BoundaryPaused = "boundary_paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum DropwiseExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
}
export type DropwiseExecutionRequest = DispenseExecutionRequest<ActionType.Dropwise>;
export type DropwiseExecutorOptions = WaterDispenseExecutorOptions;
export type DropwiseExecutionFailure = DropwiseExecutionCode | DropwiseDispenseFailure | DropwiseIntakeErrorCode | DropwiseInspectionErrorCode | CleanDriverFailure;
export type DropwiseExecutionResult = Readonly<{ status: DropwiseExecutionStatus.Succeeded; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: DropwiseExecutionStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: DropwiseExecutionStatus.Paused; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: DropwiseExecutionStatus.BoundaryPaused | DropwiseExecutionStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: DropwiseExecutionStatus.Rejected; code: DropwiseExecutionCode.DriverBusy | DropwiseExecutionCode.InvalidState }>
  | Readonly<{ status: DropwiseExecutionStatus.Blocked; code: DropwiseExecutionFailure }>;
export class DropwiseExecutionError extends Error {
  constructor(readonly code: DropwiseExecutionFailure) { super(code); this.name = "DropwiseExecutionError"; }
}
export function requireDropwiseExecution(condition: boolean, code: DropwiseExecutionFailure = DropwiseExecutionCode.InvalidState): asserts condition {
  if (!condition) throw new DropwiseExecutionError(code);
}
