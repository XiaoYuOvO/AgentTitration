import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { ShakeCompletionErrorCode } from "./shake-completion.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PositionExecutionRequest } from "../primitives/position-execution.js";
import type { WaterPositionExecutorOptions, WaterPositionBlockedCode, WaterPositionRejectedCode } from "../primitives/water-position-execution.js";

export enum ShakeDriverStatus { Succeeded = "succeeded", Waiting = "waiting", Paused = "paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum ShakeDriverCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed", ExecutionFailed = "execution_failed",
  CompletionNotDurable = "completion_not_durable", StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
}
export type ShakeDriverFailure = ShakeDriverCode | WaterPositionBlockedCode | WaterPositionRejectedCode | ShakeCompletionErrorCode;
export type ShakeDriverRequest = Pick<PositionExecutionRequest<ActionType.Shake>, "task_id" | "expected_task_version" | "identity" | "correlation">;
export type ShakeDriverOptions = WaterPositionExecutorOptions & Readonly<{ next_id: () => string }>;
export type ShakeDriverResult = Readonly<{ status: ShakeDriverStatus.Succeeded; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: ShakeDriverStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: ShakeDriverStatus.Paused | ShakeDriverStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: ShakeDriverStatus.Rejected; code: ShakeDriverCode.DriverBusy | ShakeDriverCode.InvalidState }>
  | Readonly<{ status: ShakeDriverStatus.Blocked; code: ShakeDriverFailure }>;
export class ShakeDriverError extends Error {
  constructor(readonly code: ShakeDriverCode) { super(code); this.name = "ShakeDriverError"; }
}
export function requireShakeDriver(condition: boolean, code = ShakeDriverCode.InvalidState): asserts condition {
  if (!condition) throw new ShakeDriverError(code);
}
