import type { CommitResult, DurableReceipt, StorageFault } from "../../../../../contracts/src/journal.js";
import type { SavedTitrationSegment, TitrationSegmentIdentity, TitrationSegmentRequest, TitrationSegmentWriteInput } from "../../../../../contracts/src/titration-segment.js";
import type { SimulationTitrationSegmentDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { SavedVisionWindow } from "../../../../../contracts/src/vision-window-commit.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { PumpContextErrorCode } from "../../actions/pump-context-support.js";
import type { TitrationSegmentErrorCode } from "./titration-segment-context.js";
import type { TitrationVisionSession } from "./titration-vision-session.js";
import type { WaterPumpExecutionCode, WaterPumpExecutorOptions } from "../primitives/water-pump-execution.js";

export interface TitrationSegmentStore extends Pick<SimulationBusinessPort, "readTask" | "readDevice" | "commit" | "commitFromCurrent"> {
  status(): Readonly<{ storage_epoch: number; fault: StorageFault | null }>;
  reserveTitrationSegment(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentWriteInput): Promise<CommitResult>;
  settleNotSentTitrationSegment(session: TitrationVisionSession, binding_id: string, draft: SimulationTitrationSegmentDraft): Promise<CommitResult>;
  readTitrationSegment(request_id: string): SavedTitrationSegment | null;
  readLatestVisionWindow(task_id: string): SavedVisionWindow | null;
}
export type TitrationSegmentExecutorOptions = Omit<WaterPumpExecutorOptions, "store"> & Readonly<{ store: TitrationSegmentStore; next_id?: () => string }>;
export type TitrationBrakeControl = Readonly<{ signal: AbortSignal; stopBeforeSend?: AbortSignal; registered?: () => void }>;
export type TitrationSegmentExecutionRequest = Readonly<{ request: TitrationSegmentRequest; execution_identity: TitrationSegmentIdentity;
  reserve_commit_id: string; settle_commit_id: string }>;
export enum TitrationSegmentExecutionStatus { Succeeded = "succeeded", Pending = "pending", Rejected = "rejected", Blocked = "blocked" }
export enum TitrationSegmentExecutionCode { VisionUnavailable = "vision_unavailable", UnknownDose = "unknown_dose" }
export type TitrationSegmentCode = WaterPumpExecutionCode | PumpContextErrorCode | TitrationSegmentErrorCode | TitrationSegmentExecutionCode;
export type TitrationSegmentExecutionResult = Readonly<{ status: TitrationSegmentExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Pending; receipt: DurableReceipt }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Rejected; code: TitrationSegmentCode; max_available_volume_ml?: number | null; suggested_volume_ml?: number | null }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Blocked; code: TitrationSegmentCode }>;
