import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { PauseReason } from "../../../../../../contracts/src/task-state.js";
import type {
  WaterPositionExecutorOptions, WaterPositionBlockedCode,
  WaterPositionRejectedCode, WaterValveBlockedCode, WaterValveRejectedCode, WaterPumpBlockedCode,
  WaterPumpRejectedCode,
} from "../../primitives/index.js";

export enum DispenseExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum DispenseExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state",
  StateChanged = "state_changed", ExecutionFailed = "execution_failed",
}
export type DispenseFailureCode = DispenseExecutionCode | WaterPositionBlockedCode | WaterPositionRejectedCode
  | WaterValveBlockedCode | WaterValveRejectedCode | WaterPumpBlockedCode | WaterPumpRejectedCode
  | PauseReason.DeviceNotReady | PauseReason.DeviceUnknown | PauseReason.PreconditionFailed;
export type DispenseExecutionResult = Readonly<{ status: DispenseExecutionStatus.Succeeded; task: SimulationTaskEntity; position_anchor: DispensePositionAnchor }>
  | Readonly<{ status: DispenseExecutionStatus.Rejected; code: DispenseExecutionCode.DriverBusy | DispenseExecutionCode.InvalidState }>
  | Readonly<{ status: DispenseExecutionStatus.Blocked; code: DispenseFailureCode }>;
export type DispenseExecutorOptions = WaterPositionExecutorOptions & Readonly<{ next_id: () => string }>;
export type DispensePositionAnchor = Readonly<{ position_operation_id: string; position_commit_id: string }>;
export class WaterDispenseError extends Error {
  constructor(readonly code: DispenseExecutionCode) { super(code); this.name = "WaterDispenseError"; }
}
