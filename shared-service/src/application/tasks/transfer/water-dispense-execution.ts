import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import type { WaterPositionExecutorOptions, WaterPositionExecutionRequest, WaterPositionBlockedCode, WaterPositionRejectedCode } from "../primitives/water-position-execution.js";
import type { WaterValveBlockedCode, WaterValveRejectedCode } from "../primitives/water-valve-execution.js";
import type { WaterPumpBlockedCode, WaterPumpRejectedCode } from "../primitives/water-pump-execution.js";

export enum WaterDispenseExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum WaterDispenseExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state",
  StateChanged = "state_changed", ExecutionFailed = "execution_failed",
}
export type WaterDispenseFailureCode = WaterDispenseExecutionCode | WaterPositionBlockedCode | WaterPositionRejectedCode
  | WaterValveBlockedCode | WaterValveRejectedCode | WaterPumpBlockedCode | WaterPumpRejectedCode
  | PauseReason.DeviceNotReady | PauseReason.DeviceUnknown | PauseReason.PreconditionFailed;
export type WaterDispenseExecutionRequest = Pick<WaterPositionExecutionRequest, "task_id" | "expected_task_version" | "identity" | "correlation">;
export type WaterDispenseExecutionResult = Readonly<{ status: WaterDispenseExecutionStatus.Succeeded; task: SimulationTaskEntity; position_anchor: WaterDispensePositionAnchor }>
  | Readonly<{ status: WaterDispenseExecutionStatus.Rejected; code: WaterDispenseExecutionCode.DriverBusy | WaterDispenseExecutionCode.InvalidState }>
  | Readonly<{ status: WaterDispenseExecutionStatus.Blocked; code: WaterDispenseFailureCode }>;
export type WaterDispenseExecutorOptions = WaterPositionExecutorOptions & Readonly<{ next_id: () => string }>;
export type WaterDispensePositionAnchor = Readonly<{ position_operation_id: string; position_commit_id: string }>;
export class WaterDispenseError extends Error {
  constructor(readonly code: WaterDispenseExecutionCode) { super(code); this.name = "WaterDispenseError"; }
}
