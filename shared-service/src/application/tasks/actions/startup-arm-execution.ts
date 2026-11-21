import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation, DurableReceipt, SendIntentPayload } from "../../../../../contracts/src/journal.js";
import type { DeviceFactRecorder, DevicePort, DeviceSendPolicy } from "../../../ports/device.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { ActionIdentity } from "../../actions/action-command.js";
import type { StartupInspectionErrorCode } from "../../actions/startup-inspection-context.js";
import type { StartupArmErrorCode } from "./startup-arm-transition.js";

export enum StartupArmExecutionStatus { Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum StartupArmExecutionCode {
  ExecutorBusy = "executor_busy", ExecutorBlocked = "executor_blocked", InvalidState = "invalid_state",
  CommunicationGenerationChanged = "communication_generation_changed", StorageUnavailable = "storage_unavailable",
  ReserveNotDurable = "reserve_not_durable", StorageEpochChanged = "storage_epoch_changed", ReservationInvalidated = "reservation_invalidated",
  DeviceNotRegistered = "device_not_registered", RegistrationNotDurable = "registration_not_durable",
  DeviceTerminalUnavailable = "device_terminal_unavailable", ObservationNotDurable = "observation_not_durable",
  SettleNotDurable = "settle_not_durable", ExecutionFailed = "execution_failed",
}
export type StartupArmExecutionRequest = Readonly<{ preparation?: boolean; task_id: string; expected_task_version: number; identity: ActionIdentity<ActionType.Start>;
  arm_node_id: string; execution_identity: Readonly<{ unit_id: string; operation_id: string }>;
  reserve_commit_id: string; settle_commit_id: string; correlation: Correlation }>;
export type StartupArmRejectedCode = StartupArmExecutionCode.ExecutorBusy | StartupArmExecutionCode.InvalidState
  | StartupArmExecutionCode.CommunicationGenerationChanged | StartupArmErrorCode | StartupInspectionErrorCode;
export type StartupArmBlockedCode = Exclude<StartupArmExecutionCode, StartupArmExecutionCode.ExecutorBusy | StartupArmExecutionCode.InvalidState>
  | StartupArmErrorCode | StartupInspectionErrorCode;
export type StartupArmExecutionResult = Readonly<{ status: StartupArmExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: StartupArmExecutionStatus.Rejected; code: StartupArmRejectedCode }>
  | Readonly<{ status: StartupArmExecutionStatus.Blocked; code: StartupArmBlockedCode }>;
export type StartupArmExecutorOptions = Readonly<{ store: SimulationBusinessPort; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number }>;
