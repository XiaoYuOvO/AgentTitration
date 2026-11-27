import type { CommitResult, DurableReceipt, FactDraft, SavedDeviceFact, StorageFault, WriteResult, WriteStatus } from "../../../../../contracts/src/journal.js";
import type { AppliedSegmentSpeed, SavedTitrationSegment, TitrationSegmentIdentity, TitrationSegmentRequest, TitrationSegmentWriteInput } from "../../../../../contracts/src/titration-segment.js";
import type { SimulationTitrationSegmentDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { SavedVisionWindow, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { PumpContextErrorCode } from "../../actions/transfer/index.js";
import type { TitrationSegmentErrorCode } from "./titration-segment-context.js";
import type { TitrationVisionSession } from "./titration-vision-session.js";
import type { SavedPumpObservation, WaterPumpExecutionCode, WaterPumpExecutorOptions } from "../primitives/index.js";

export type TitrationSegmentBatchFact = Readonly<{ draft: FactDraft; payload: Omit<SavedDeviceFact, "event_id"> }>;
export type TitrationSegmentBatchInput = Readonly<{
  original: TitrationSegmentBatchFact;
  control?: TitrationSegmentBatchFact;
  next_window?: VisionWindowIdentity;
  allow_next_window?: () => boolean;
  buildSettle: (observations: { original: SavedPumpObservation; control?: SavedPumpObservation }) => SimulationTitrationSegmentDraft;
}>;
export type TitrationSegmentBatchResult =
  | Readonly<{ status: WriteStatus.Durable; settle_receipt: DurableReceipt; next_window_receipt: DurableReceipt | null }>
  | Readonly<{ status: WriteStatus.Rejected | WriteStatus.StorageFault; failure: Exclude<WriteResult, { status: WriteStatus.Durable }> }>;

export interface TitrationSegmentStore extends Pick<SimulationBusinessPort, "readTask" | "readDevice" | "commit" | "commitFromCurrent"> {
  status(): Readonly<{ storage_epoch: number; fault: StorageFault | null }>;
  reserveTitrationSegment(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentWriteInput): Promise<CommitResult>;
  settleNotSentTitrationSegment(session: TitrationVisionSession, binding_id: string, build: () => SimulationTitrationSegmentDraft): Promise<CommitResult>;
  settleTitrationSegmentBatch?(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentBatchInput): Promise<TitrationSegmentBatchResult>;
  readTitrationSegment(request_id: string): SavedTitrationSegment | null;
  readLatestVisionWindow(task_id: string): SavedVisionWindow | null;
}
export type TitrationSegmentExecutorOptions = Omit<WaterPumpExecutorOptions, "store"> & Readonly<{ store: TitrationSegmentStore; next_id?: () => string }>;
export type TitrationBrakeControl = Readonly<{ signal: AbortSignal; stopBeforeSend?: AbortSignal; registered?: (speed: AppliedSegmentSpeed) => void }>;
export type TitrationSegmentExecutionRequest = Readonly<{ request: TitrationSegmentRequest; execution_identity: TitrationSegmentIdentity;
  reserve_commit_id: string; settle_commit_id: string; next_window?: VisionWindowIdentity }>;
export enum TitrationSegmentExecutionStatus { Succeeded = "succeeded", Pending = "pending", Rejected = "rejected", Blocked = "blocked" }
export enum TitrationSegmentExecutionCode { VisionUnavailable = "vision_unavailable", UnknownDose = "unknown_dose" }
export type TitrationSegmentCode = WaterPumpExecutionCode | PumpContextErrorCode | TitrationSegmentErrorCode | TitrationSegmentExecutionCode;
export type TitrationSegmentExecutionResult = Readonly<{ status: TitrationSegmentExecutionStatus.Succeeded; receipt: DurableReceipt; next_window_receipt?: DurableReceipt | null }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Pending; receipt: DurableReceipt }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Rejected; code: TitrationSegmentCode; max_available_volume_ml?: number | null; suggested_volume_ml?: number | null }>
  | Readonly<{ status: TitrationSegmentExecutionStatus.Blocked; code: TitrationSegmentCode }>;
