import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PauseReason } from "../../../../../contracts/src/task-state.js";
import type { PositionExecutionRequest } from "../primitives/position-execution.js";
import type { WaterDispenseExecutorOptions, WaterDispensePositionAnchor } from "../transfer/water-dispense-execution.js";
import type { CleanWaitCode } from "./clean-wait-executor.js";
import type { WaterPositionBlockedCode, WaterPositionRejectedCode } from "../primitives/water-position-execution.js";
import type { WaterValveBlockedCode, WaterValveRejectedCode } from "../primitives/water-valve-execution.js";
import type { WaterPumpBlockedCode, WaterPumpRejectedCode } from "../primitives/water-pump-execution.js";

export enum CleanDriverStatus { Succeeded = "succeeded", Waiting = "waiting", Paused = "paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum CleanDriverCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed", ExecutionFailed = "execution_failed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed", CycleNotDurable = "cycle_not_durable",
}
export type CleanDriverFailure = CleanDriverCode | WaterPositionBlockedCode | WaterPositionRejectedCode | WaterValveBlockedCode | WaterValveRejectedCode
  | WaterPumpBlockedCode | WaterPumpRejectedCode | CleanWaitCode | PauseReason.DeviceNotReady | PauseReason.DeviceUnknown | PauseReason.PreconditionFailed;
export type CleanDriverAction = ActionType.Add | ActionType.Clean | ActionType.Dropwise | ActionType.Titrate;
export type CleanDriverRequest<A extends CleanDriverAction = ActionType.Add> = Pick<PositionExecutionRequest<A>, "task_id" | "expected_task_version" | "identity" | "correlation">;
export type CleanDriverOptions = WaterDispenseExecutorOptions;
export type CleanDriverResult = Readonly<{ status: CleanDriverStatus.Succeeded; task: SimulationTaskEntity; position_anchor: WaterDispensePositionAnchor }>
  | Readonly<{ status: CleanDriverStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: CleanDriverStatus.Paused | CleanDriverStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: CleanDriverStatus.Rejected; code: CleanDriverCode.DriverBusy | CleanDriverCode.InvalidState }>
  | Readonly<{ status: CleanDriverStatus.Blocked; code: CleanDriverFailure }>;
export class CleanDriverError extends Error {
  constructor(readonly code: CleanDriverCode) { super(code); this.name = "CleanDriverError"; }
}
export function requireCleanDriver(condition: boolean, code = CleanDriverCode.InvalidState): asserts condition {
  if (!condition) throw new CleanDriverError(code);
}
