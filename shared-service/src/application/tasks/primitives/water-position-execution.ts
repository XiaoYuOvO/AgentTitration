import type { ActionIdentity } from "../../actions/action-command.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation, DurableReceipt, SendIntentPayload } from "../../../../../contracts/src/journal.js";
import type { DeviceFactRecorder, DevicePort, DeviceSendPolicy } from "../../../ports/device.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { WaterPositionErrorCode, WaterPositionInput } from "../transfer/water-position-transition.js";

export enum WaterPositionExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum WaterPositionExecutionCode {
  ExecutorBusy = "executor_busy", ExecutorBlocked = "executor_blocked", InvalidState = "invalid_state",
  CommunicationGenerationChanged = "communication_generation_changed", StorageUnavailable = "storage_unavailable",
  ReserveNotDurable = "reserve_not_durable", AdvanceNotDurable = "advance_not_durable", StorageEpochChanged = "storage_epoch_changed",
  AdvanceControlChanged = "advance_control_changed",
  ReservationInvalidated = "reservation_invalidated", DeviceNotRegistered = "device_not_registered",
  RegistrationNotDurable = "registration_not_durable", DeviceTerminalUnavailable = "device_terminal_unavailable",
  ObservationNotDurable = "observation_not_durable", SettleNotDurable = "settle_not_durable", RefreshNotDurable = "refresh_not_durable", ExecutionFailed = "execution_failed",
}
export type WaterPositionExecutionRequest = Readonly<{
  task_id: string; expected_task_version: number; identity: ActionIdentity<ActionType.Water>;
  execution_identity: NonNullable<WaterPositionInput["execution_identity"]>;
  reserve_commit_id: string; settle_commit_id: string; correlation: Correlation;
}>;
export type WaterPositionAdvanceRequest = Pick<WaterPositionExecutionRequest, "task_id" | "expected_task_version" | "identity" | "correlation">
  & Readonly<{ operation_id: string; commit_id: string }>;
export type WaterPositionRejectedCode = WaterPositionExecutionCode.ExecutorBusy | WaterPositionExecutionCode.InvalidState
  | WaterPositionExecutionCode.CommunicationGenerationChanged | WaterPositionExecutionCode.AdvanceControlChanged | WaterPositionErrorCode;
export type WaterPositionBlockedCode = Exclude<WaterPositionExecutionCode,
  WaterPositionExecutionCode.ExecutorBusy | WaterPositionExecutionCode.InvalidState | WaterPositionExecutionCode.AdvanceControlChanged> | WaterPositionErrorCode;
export type WaterPositionExecutionResult = Readonly<{ status: WaterPositionExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: WaterPositionExecutionStatus.Rejected; code: WaterPositionRejectedCode }>
  | Readonly<{ status: WaterPositionExecutionStatus.Blocked; code: WaterPositionBlockedCode }>;
export type WaterPositionExecutorOptions = Readonly<{
  store: SimulationBusinessPort; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number;
}>;
