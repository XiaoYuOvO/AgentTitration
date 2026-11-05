import type { ActionIdentity } from "../actions/action-command.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { Correlation, DurableReceipt, SendIntentPayload } from "../../../../contracts/src/journal.js";
import type { DeviceFactRecorder, DevicePort, DeviceSendPolicy } from "../../ports/device.js";
import type { SimulationBusinessPort } from "../../ports/storage.js";
import type { WaterPumpErrorCode, WaterPumpInput } from "../actions/water-pump-context.js";

export enum WaterPumpExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum WaterPumpExecutionCode {
  ExecutorBusy = "executor_busy", ExecutorBlocked = "executor_blocked", InvalidState = "invalid_state",
  CommunicationGenerationChanged = "communication_generation_changed", StorageUnavailable = "storage_unavailable",
  ReserveNotDurable = "reserve_not_durable", StorageEpochChanged = "storage_epoch_changed", ReservationInvalidated = "reservation_invalidated",
  DeviceNotRegistered = "device_not_registered", RegistrationNotDurable = "registration_not_durable",
  DeviceTerminalUnavailable = "device_terminal_unavailable", ObservationNotDurable = "observation_not_durable",
  SettleNotDurable = "settle_not_durable", ExecutionFailed = "execution_failed",
}
export type WaterPumpExecutionRequest = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<ActionType.Water>;
  execution_identity: NonNullable<WaterPumpInput["execution_identity"]>; reserve_commit_id: string; settle_commit_id: string; correlation: Correlation }>;
export type WaterPumpRejectedCode = WaterPumpExecutionCode.ExecutorBusy | WaterPumpExecutionCode.InvalidState
  | WaterPumpExecutionCode.CommunicationGenerationChanged | WaterPumpErrorCode;
export type WaterPumpBlockedCode = Exclude<WaterPumpExecutionCode, WaterPumpExecutionCode.ExecutorBusy | WaterPumpExecutionCode.InvalidState> | WaterPumpErrorCode;
export type WaterPumpExecutionResult = Readonly<{ status: WaterPumpExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: WaterPumpExecutionStatus.Rejected; code: WaterPumpRejectedCode }>
  | Readonly<{ status: WaterPumpExecutionStatus.Blocked; code: WaterPumpBlockedCode }>;
export type WaterPumpExecutorOptions = Readonly<{ store: SimulationBusinessPort; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number }>;
