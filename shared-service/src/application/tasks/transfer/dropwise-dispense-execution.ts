import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import type { WaterDispenseFailureCode, WaterDispensePositionAnchor } from "./water-dispense-execution.js";

export enum DropwiseDispenseExecutionStatus { Succeeded = "succeeded", Waiting = "waiting", Rejected = "rejected", Blocked = "blocked" }
export enum DropwiseDispenseExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed", ExecutionFailed = "execution_failed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
}
export type DropwiseDispenseExecutionRequest = DispenseExecutionRequest<ActionType.Dropwise>;
export type DropwiseDispenseFailure = DropwiseDispenseExecutionCode | WaterDispenseFailureCode;
export type DropwiseDispenseExecutionResult = Readonly<{ status: DropwiseDispenseExecutionStatus.Succeeded; task: SimulationTaskEntity; position_anchor: WaterDispensePositionAnchor }>
  | Readonly<{ status: DropwiseDispenseExecutionStatus.Waiting; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: DropwiseDispenseExecutionStatus.Rejected; code: DropwiseDispenseExecutionCode.DriverBusy | DropwiseDispenseExecutionCode.InvalidState }>
  | Readonly<{ status: DropwiseDispenseExecutionStatus.Blocked; code: DropwiseDispenseFailure }>;
export class DropwiseDispenseError extends Error {
  constructor(readonly code: DropwiseDispenseFailure) { super(code); this.name = "DropwiseDispenseError"; }
}
export function requireDropwiseDispense(condition: boolean, code: DropwiseDispenseFailure = DropwiseDispenseExecutionCode.InvalidState): asserts condition {
  if (!condition) throw new DropwiseDispenseError(code);
}
