import type { ActionIdentity } from "../../actions/core/index.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation, DurableReceipt, SendIntentPayload } from "../../../../../contracts/src/journal.js";
import type { DeviceFactRecorder, DevicePort, DeviceSendPolicy } from "../../../ports/device.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { ValveContextErrorCode } from "../../actions/transfer/index.js";
import type { DeviceTransitionInput } from "../../actions/core/index.js";

export enum WaterValveExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum WaterValveExecutionCode {
  ExecutorBusy = "executor_busy", ExecutorBlocked = "executor_blocked", InvalidState = "invalid_state",
  CommunicationGenerationChanged = "communication_generation_changed", StorageUnavailable = "storage_unavailable",
  ReserveNotDurable = "reserve_not_durable", StorageEpochChanged = "storage_epoch_changed", ReservationInvalidated = "reservation_invalidated",
  DeviceNotRegistered = "device_not_registered", RegistrationNotDurable = "registration_not_durable",
  DeviceTerminalUnavailable = "device_terminal_unavailable", ObservationNotDurable = "observation_not_durable",
  SettleNotDurable = "settle_not_durable", ExecutionFailed = "execution_failed",
}
export type WaterValveExecutionRequest = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<ActionType.Water>;
  execution_identity: NonNullable<DeviceTransitionInput["execution_identity"]>; reserve_commit_id: string; settle_commit_id: string; correlation: Correlation }>;
export type WaterValveRejectedCode = WaterValveExecutionCode.ExecutorBusy | WaterValveExecutionCode.InvalidState
  | WaterValveExecutionCode.CommunicationGenerationChanged | ValveContextErrorCode;
export type WaterValveBlockedCode = Exclude<WaterValveExecutionCode, WaterValveExecutionCode.ExecutorBusy | WaterValveExecutionCode.InvalidState> | ValveContextErrorCode;
export type WaterValveExecutionResult = Readonly<{ status: WaterValveExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: WaterValveExecutionStatus.Rejected; code: WaterValveRejectedCode }>
  | Readonly<{ status: WaterValveExecutionStatus.Blocked; code: WaterValveBlockedCode }>;
export type WaterValveExecutorOptions = Readonly<{ store: SimulationBusinessPort; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number }>;
