import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type {
  DispenseExecutionRequest, DispenseExecutorOptions, DispenseFailureCode, TransferExecutionStatus,
} from "../shared/index.js";
import type { WaterLifecycleErrorCode } from "../../../actions/water/index.js";
import type { DurableReceipt } from "../../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import type { CleanDriverFailure } from "../../cleaning/index.js";

export enum WaterExecutionCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed",
  StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable", ExecutionFailed = "execution_failed",
}

export type WaterExecutionRequest = DispenseExecutionRequest<ActionType.Water>;

export type WaterExecutorOptions = DispenseExecutorOptions;

export type WaterExecutionFailureCode = WaterExecutionCode | DispenseFailureCode | WaterLifecycleErrorCode | CleanDriverFailure;

export type WaterExecutionResult = Readonly<{ status: TransferExecutionStatus.Succeeded; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: TransferExecutionStatus.Paused | TransferExecutionStatus.Cancelled; task: SimulationTaskEntity; receipt?: DurableReceipt }>
  | Readonly<{ status: TransferExecutionStatus.Rejected; code: WaterExecutionCode.DriverBusy | WaterExecutionCode.InvalidState }>
  | Readonly<{ status: TransferExecutionStatus.Blocked; code: WaterExecutionFailureCode }>;

export class WaterExecutionError extends Error {
  constructor(readonly code: WaterExecutionFailureCode) { super(code); this.name = "WaterExecutionError"; }
}

export function requireWaterExecution(condition: boolean, code: WaterExecutionFailureCode = WaterExecutionCode.InvalidState): asserts condition {
  if (!condition) throw new WaterExecutionError(code);
}
