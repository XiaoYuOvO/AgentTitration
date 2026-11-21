import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { WaterDispenseExecutionRequest, WaterDispenseExecutorOptions, WaterDispenseFailureCode } from "./water-dispense-execution.js";
import type { WaterLifecycleErrorCode } from "./water-lifecycle-types.js";

export enum WaterExecutionStatus { Succeeded = "succeeded", Paused = "paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum WaterExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
}
export type WaterExecutionRequest = WaterDispenseExecutionRequest;
export type WaterExecutorOptions = WaterDispenseExecutorOptions;
export type WaterExecutionFailureCode = WaterExecutionCode | WaterDispenseFailureCode | WaterLifecycleErrorCode;
export type WaterExecutionResult = Readonly<{ status: WaterExecutionStatus.Succeeded | WaterExecutionStatus.Paused | WaterExecutionStatus.Cancelled; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: WaterExecutionStatus.Rejected; code: WaterExecutionCode.DriverBusy | WaterExecutionCode.InvalidState }>
  | Readonly<{ status: WaterExecutionStatus.Blocked; code: WaterExecutionFailureCode }>;
export class WaterExecutionError extends Error {
  constructor(readonly code: WaterExecutionFailureCode) { super(code); this.name = "WaterExecutionError"; }
}
export function requireWaterExecution(condition: boolean, code: WaterExecutionFailureCode = WaterExecutionCode.InvalidState): asserts condition {
  if (!condition) throw new WaterExecutionError(code);
}
