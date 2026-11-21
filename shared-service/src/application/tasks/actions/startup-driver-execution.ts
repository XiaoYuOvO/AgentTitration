import type { StartupStage } from "../../../../../contracts/src/action-progress.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { StartupInspectionErrorCode } from "../../actions/startup-inspection-context.js";
import type { StartupArmBlockedCode, StartupArmExecutionRequest, StartupArmExecutorOptions, StartupArmRejectedCode } from "./startup-arm-execution.js";

export enum StartupDriverStatus { Succeeded = "succeeded", Paused = "paused", BoundaryPaused = "boundary_paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum StartupDriverCode {
  DriverBusy = "driver_busy", DriverBlocked = "driver_blocked", InvalidState = "invalid_state", StateChanged = "state_changed", ExecutionFailed = "execution_failed",
  InspectionNotDurable = "inspection_not_durable", StorageUnavailable = "storage_unavailable", StorageEpochChanged = "storage_epoch_changed", CommunicationGenerationChanged = "communication_generation_changed",
}
export type StartupDriverFailure = StartupDriverCode | StartupArmBlockedCode | StartupArmRejectedCode | StartupInspectionErrorCode;
export type StartupDriverRequest = Pick<StartupArmExecutionRequest, "task_id" | "expected_task_version" | "identity" | "correlation">;
export type StartupDriverOptions = StartupArmExecutorOptions & Readonly<{ next_id: () => string }>;
export type StartupDriverResult = Readonly<{ status: StartupDriverStatus.Succeeded; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: StartupDriverStatus.Paused; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: StartupDriverStatus.BoundaryPaused | StartupDriverStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: StartupDriverStatus.Rejected; code: StartupDriverCode.DriverBusy | StartupDriverCode.InvalidState }>
  | Readonly<{ status: StartupDriverStatus.Blocked; code: StartupDriverFailure }>;
export type StartupDriverState = Readonly<{ active: boolean; blocked: boolean; code: StartupDriverFailure | null; stage: StartupStage | null }>;
export class StartupDriverError extends Error {
  constructor(readonly code: StartupDriverFailure) { super(code); this.name = "StartupDriverError"; }
}
export function requireStartupDriver(condition: boolean, code: StartupDriverFailure = StartupDriverCode.InvalidState): asserts condition {
  if (!condition) throw new StartupDriverError(code);
}
