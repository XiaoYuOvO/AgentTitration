import type { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { DispenseExecutionRequest } from "./dispense-driver-scope.js";
import type { WaterDispenseExecutorOptions, WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { CleanWaitCode } from "./clean-wait-executor.js";
import type { PauseReason } from "../../../../contracts/src/task-state.js";
import type { WaterPositionBlockedCode, WaterPositionRejectedCode } from "./water-position-execution.js";
import type { WaterValveBlockedCode, WaterValveRejectedCode } from "./water-valve-execution.js";
import type { WaterPumpBlockedCode, WaterPumpRejectedCode } from "./water-pump-execution.js";

export enum PostCleanDriverStatus { Succeeded = "succeeded", Waiting = "waiting", Rejected = "rejected", Blocked = "blocked" }
export enum PostCleanDriverCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed", ExecutionFailed = "execution_failed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed", CycleNotDurable = "cycle_not_durable",
}
export type PostCleanDriverFailure = PostCleanDriverCode | WaterPositionBlockedCode | WaterPositionRejectedCode | WaterValveBlockedCode | WaterValveRejectedCode
  | WaterPumpBlockedCode | WaterPumpRejectedCode | CleanWaitCode | PauseReason.DeviceNotReady | PauseReason.DeviceUnknown | PauseReason.PreconditionFailed;
export type PostCleanDriverRequest = DispenseExecutionRequest<ActionType.Add>;
export type PostCleanDriverOptions = WaterDispenseExecutorOptions;
export type PostCleanDriverResult = Readonly<{ status: PostCleanDriverStatus.Succeeded; task: SimulationTaskEntity; position_anchor: WaterDispensePositionAnchor }>
  | Readonly<{ status: PostCleanDriverStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: PostCleanDriverStatus.Rejected; code: PostCleanDriverCode.DriverBusy | PostCleanDriverCode.InvalidState }>
  | Readonly<{ status: PostCleanDriverStatus.Blocked; code: PostCleanDriverFailure }>;
export class PostCleanDriverError extends Error {
  constructor(readonly code: PostCleanDriverCode) { super(code); this.name = "PostCleanDriverError"; }
}
export function requirePostCleanDriver(condition: boolean, code = PostCleanDriverCode.InvalidState): asserts condition {
  if (!condition) throw new PostCleanDriverError(code);
}
