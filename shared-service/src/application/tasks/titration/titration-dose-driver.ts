import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferDirection } from "../../../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { SavedTitrationRefill, TitrationRefillWriteInput } from "../../../../../contracts/src/titration-refill.js";
import type { SavedTitrationSegment, TitrationSegmentRequest } from "../../../../../contracts/src/titration-segment.js";
import type { SavedVisionWindow, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ExactRational } from "../../../domain/numeric.js";
import { sameVisionScope } from "../../../domain/vision-binding.js";
import { requireExecutableVisionWindow, settledVisionBasis } from "../core/prepare-next-vision-window.js";
import { prepareTitrationFinalReview } from "./prepare-titration-final-review.js";
import { TitrationSegmentError, TitrationSegmentErrorCode } from "./titration-segment-context.js";
import { TitrationSegmentExecutionStatus } from "./titration-segment-execution.js";
import type { TitrationBrakeControl, TitrationSegmentCode, TitrationSegmentStore } from "./titration-segment-execution.js";
import { TitrationSegmentExecutor } from "./titration-segment-executor.js";
import { prepareTitrationTargetCommit } from "./titration-target-commit.js";
import { TitrationTransferDriver, TitrationTransferInterrupted } from "./titration-transfer-driver.js";
import type { TitrationVisionSession } from "./titration-vision-session.js";
import {
  DispenseExecutionStatus, type DispenseFailureCode, type DispensePositionAnchor,
} from "../transfer/shared/index.js";
import type { TitrationTransferOptions } from "./titration-transfer-driver.js";

export enum TitrationRefillEventKind { Started = "refill_started", Progress = "refill_progress", Completed = "refill_completed" }
export enum TitrationRefillStep { Intake = "intake", ReturnToTarget = "return_to_target", Completed = "completed" }
export type TitrationRefillNotice =
  | Readonly<{ kind: TitrationRefillEventKind.Started; binding: VisionBinding; request_id: string; logical_operation_id: string; stage: TitrationRefillStep.Intake }>
  | Readonly<{ kind: TitrationRefillEventKind.Progress; binding: VisionBinding; request_id: string; logical_operation_id: string; stage: TitrationRefillStep.ReturnToTarget; syringe_volume_nl: ExactRational | null }>
  | Readonly<{ kind: TitrationRefillEventKind.Completed; binding: VisionBinding; request_id: string; logical_operation_id: string; syringe_volume_nl: ExactRational | null; window: SavedVisionWindow }>;
export interface TitrationDoseStore extends TitrationSegmentStore {
  readTitrationRefill(request_id: string): SavedTitrationRefill | null;
  startTitrationRefill(session: TitrationVisionSession, binding_id: string, input: TitrationRefillWriteInput): Promise<CommitResult>;
  openNextVisionWindow(session: TitrationVisionSession, binding_id: string, request_id: string, input: VisionWindowIdentity): Promise<CommitResult>;
  openRefillVisionWindow(session: TitrationVisionSession, binding_id: string, request_id: string, valve_operation_id: string, input: VisionWindowIdentity): Promise<CommitResult>;
}
export type TitrationDoseOptions = TitrationTransferOptions & Readonly<{ store: TitrationDoseStore; onRefill?: (notice: TitrationRefillNotice) => void }>;
export enum TitrationDoseStatus { Segment = "segment", Refill = "refill", Controlled = "controlled", Boundary = "boundary", FinalReview = "final_review", RefillRequired = "refill_required", Historical = "historical", Rejected = "rejected", Blocked = "blocked" }
export enum TitrationDoseCode { Busy = "busy", InvalidState = "invalid_state", VisionUnavailable = "vision_unavailable", StorageUnavailable = "storage_unavailable", ExecutionFailed = "execution_failed" }
export type TitrationDoseResult =
  | Readonly<{ status: TitrationDoseStatus.Segment | TitrationDoseStatus.Refill; receipt: DurableReceipt; window: SavedVisionWindow }>
  | Readonly<{ status: TitrationDoseStatus.Controlled; task_status: TaskStatus.Paused | TaskStatus.Cancelled; receipt: DurableReceipt }>
  | Readonly<{ status: TitrationDoseStatus.FinalReview; receipt: DurableReceipt; final_review_id: string; start_event_id: string; deadline_at: string }>
  | Readonly<{ status: TitrationDoseStatus.Historical; receipt: DurableReceipt; segment_accepted: boolean }>
  | Readonly<{ status: TitrationDoseStatus.Boundary }>
  | Readonly<{ status: TitrationDoseStatus.RefillRequired; receipt: DurableReceipt }>
  | Readonly<{ status: TitrationDoseStatus.Rejected; code: TitrationDoseCode | TitrationSegmentCode | DispenseFailureCode; max_available_volume_ml?: number | null; suggested_volume_ml?: number | null }>
  | Readonly<{ status: TitrationDoseStatus.Blocked; code: TitrationDoseCode | TitrationSegmentCode | DispenseFailureCode }>;
type Binding = Readonly<{ session: TitrationVisionSession; binding_id: string }>;
type Boundary = Readonly<{ received(): boolean; completed(): boolean }>;
const boundary = { status: TitrationDoseStatus.Boundary } as const;
class DoseError extends Error {
  constructor(readonly code: TitrationDoseCode | DispenseFailureCode) { super(code); }
}
function requireDose(condition: boolean, code = TitrationDoseCode.InvalidState): asserts condition {
  if (!condition) throw new DoseError(code);
}
function durable(result: CommitResult): DurableReceipt {
  requireDose(result.status === WriteStatus.Durable, TitrationDoseCode.StorageUnavailable);
  return result.receipt;
}
export class TitrationDoseDriver {
  private readonly segment: TitrationSegmentExecutor;
  private readonly transfer: TitrationTransferDriver;
  private active = false;
  constructor(private readonly options: TitrationDoseOptions) {
    this.segment = new TitrationSegmentExecutor(options);
    this.transfer = new TitrationTransferDriver(options);
  }
  async execute(binding: Binding, input: TitrationSegmentRequest, brake?: TitrationBrakeControl, control?: Boundary): Promise<TitrationDoseResult> {
    if (this.active) return { status: TitrationDoseStatus.Rejected, code: TitrationDoseCode.Busy };
    this.active = true;
    try { return await this.run(binding, immutableCopy(input), brake, control); }
    catch (error) {
      if (error instanceof TitrationTransferInterrupted) return boundary;
      return { status: TitrationDoseStatus.Blocked, code: error instanceof DoseError || error instanceof TitrationSegmentError ? error.code : TitrationDoseCode.ExecutionFailed };
    }
    finally { this.active = false; }
  }
  private async run({ session, binding_id }: Binding, request: TitrationSegmentRequest, brake?: TitrationBrakeControl, control?: Boundary): Promise<TitrationDoseResult> {
    const { store, next_id: id } = this.options, binding = { session, binding_id };
    if (control?.received()) return boundary;
    if (store.readTitrationRefill(request.request_id) !== null) return this.refill(binding, request, control);
    const reserve_commit_id = id();
    const next_window = control?.received() ? undefined : this.identity();
    const result = await this.segment.execute(session, binding_id, {
      request, execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id, settle_commit_id: id(),
      ...(next_window ? { next_window } : {}),
    }, brake, control ? () => !control.received() : undefined);
    return this.finishSegment(binding, request, reserve_commit_id, result, control);
  }
  private async finishSegment(binding: Binding, request: TitrationSegmentRequest, reserve_commit_id: string,
    result: Awaited<ReturnType<TitrationSegmentExecutor["execute"]>>, control?: Boundary): Promise<TitrationDoseResult> {
    const { store } = this.options;
    if (result.status === TitrationSegmentExecutionStatus.Rejected) {
      if (result.code === TitrationSegmentErrorCode.RefillRequired) return control?.received() ? boundary : this.refill(binding, request, control);
      return {
        status: TitrationDoseStatus.Rejected, code: result.code,
        ...(result.max_available_volume_ml !== undefined ? { max_available_volume_ml: result.max_available_volume_ml } : {}),
        ...(result.suggested_volume_ml !== undefined ? { suggested_volume_ml: result.suggested_volume_ml } : {}),
      };
    }
    if (result.status === TitrationSegmentExecutionStatus.Blocked) return { status: TitrationDoseStatus.Blocked, code: result.code };
    const saved = store.readTitrationSegment(request.request_id);
    requireDose(saved !== null);
    if (saved.reserve.commit.commit_id !== reserve_commit_id || result.status === TitrationSegmentExecutionStatus.Pending) {
      return { status: TitrationDoseStatus.Historical, receipt: result.receipt, segment_accepted: true };
    }
    requireDose(saved.settle?.receipt.event_id === result.receipt.event_id);
    const task_status = saved.settle.commit.changes[0].replacement.value.status;
    if (task_status === TaskStatus.Paused || task_status === TaskStatus.Cancelled) {
      return { status: TitrationDoseStatus.Controlled, task_status, receipt: result.receipt };
    }
    if (control?.received()) return boundary;
    if (result.next_window_receipt) {
      const window = store.readLatestVisionWindow(request.task_id);
      requireDose(window !== null && window.receipt.event_id === result.next_window_receipt.event_id);
      return { status: TitrationDoseStatus.Segment, receipt: result.receipt, window };
    }
    return this.afterSegment(binding, request, saved, result.receipt);
  }
  private identity(): VisionWindowIdentity {
    const { next_id: id, now } = this.options;
    return { commit_id: id(), operation_id: id(), dose_epoch: id(), now_ms: now() };
  }
  private current(task_id: string) {
    const task = this.options.store.readTask(task_id), device = this.options.store.readDevice(this.options.device_id);
    requireDose(task !== null && device !== null);
    return { task, device, now_ms: this.options.now() };
  }
  private window(task_id: string, opened: CommitResult): SavedVisionWindow {
    const receipt = durable(opened), window = this.options.store.readLatestVisionWindow(task_id);
    requireDose(window !== null && window.receipt.event_id === receipt.event_id);
    return window;
  }
  private async afterSegment({ session, binding_id }: Binding, request: TitrationSegmentRequest, saved: SavedTitrationSegment, receipt: DurableReceipt): Promise<TitrationDoseResult> {
    const { store, next_id: id } = this.options, current = this.current(request.task_id), identity = this.identity();
    requireDose(sameVisionScope(session.connectedBinding(binding_id), saved.reserve.commit.payload.binding), TitrationDoseCode.VisionUnavailable);
    try {
      const { actionProgress } = settledVisionBasis(current, saved), definition = ValidatedTaskDefinition.create(current.task);
      requireDose(definition !== undefined);
      requireExecutableVisionWindow(current, actionProgress, definition);
    }
    catch (error) {
      if (error instanceof TitrationSegmentError && error.code === TitrationSegmentErrorCode.RefillRequired) return { status: TitrationDoseStatus.RefillRequired, receipt };
      if (!(error instanceof TitrationSegmentError) || error.code !== TitrationSegmentErrorCode.BudgetExceeded) throw error;
      const final_review_id = id(), draft = prepareTitrationFinalReview(current, saved, { ...identity, final_review_id });
      const review = draft.changes[0].replacement.value.progress;
      requireDose(review?.action === ActionType.Titrate && review.final_review !== null);
      const start = durable(await store.commit(draft));
      return { status: TitrationDoseStatus.FinalReview, receipt, final_review_id, start_event_id: start.event_id, deadline_at: review.final_review.deadline_at };
    }
    const opened = await store.openNextVisionWindow(session, binding_id, request.request_id, identity);
    return { status: TitrationDoseStatus.Segment, receipt, window: this.window(request.task_id, opened) };
  }
  private async driveTransfer(task_id: string, direction: TransferDirection, anchor: DispensePositionAnchor, mayResume: () => boolean, control?: Boundary) {
    const { task } = this.current(task_id), actionProgress = task.value.progress;
    requireDose(actionProgress?.action === ActionType.Titrate && actionProgress.transfer_progress !== null);
    const result = await this.transfer.execute({ task_id, expected_task_version: task.value.task_version, direction, position_anchor: anchor,
      identity: { action_id: actionProgress.action_id, action_index: actionProgress.action_index, node_id: actionProgress.transfer_progress.node_id, vision_session_id: actionProgress.vision_session_id },
      correlation: { vision_session_id: actionProgress.vision_session_id } }, mayResume, () => control?.completed() ?? false);
    if ("code" in result) throw new DoseError(result.code);
    return result;
  }
  private syringeVolume(device: ReturnType<TitrationDoseDriver["current"]>["device"]): ExactRational | null {
    const contents = device.value.liquid_path.syringe_contents;
    return contents.knowledge === StateCertainty.Known ? contents.value.volume_nl : null;
  }
  private async refill({ session, binding_id }: Binding, request: TitrationSegmentRequest, control?: Boundary): Promise<TitrationDoseResult> {
    const { store, next_id: id, onRefill } = this.options;
    const identity = { commit_id: id(), operation_id: id(), transfer_node_id: id(), now_ms: this.options.now() };
    const started = await store.startTitrationRefill(session, binding_id, { ...identity, request });
    if (started.status === WriteStatus.Rejected) return { status: TitrationDoseStatus.Rejected, code: TitrationDoseCode.InvalidState };
    if (started.status === WriteStatus.AlreadyCommitted) return { status: TitrationDoseStatus.Historical, receipt: started.receipt, segment_accepted: false };
    const receipt = durable(started);
    const refillBinding = session.connectedBinding(binding_id);
    if (refillBinding) {
      onRefill?.({ kind: TitrationRefillEventKind.Started, binding: refillBinding, request_id: request.request_id,
        logical_operation_id: request.logical_operation_id, stage: TitrationRefillStep.Intake });
    }
    const intake = await this.driveTransfer(request.task_id, TransferDirection.Aspirate,
      { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id },
      () => session.connectedBinding(binding_id) !== null, control);
    if (intake.status !== DispenseExecutionStatus.Succeeded) {
      const task_status = intake.task.value.status;
      requireDose(task_status === TaskStatus.Paused || task_status === TaskStatus.Cancelled);
      return { status: TitrationDoseStatus.Controlled, task_status, receipt: intake.receipt };
    }
    if (control?.completed()) return boundary;
    const current = this.current(request.task_id), actionProgress = current.task.value.progress;
    requireDose(actionProgress?.action === ActionType.Titrate);
    const afterIntakeBinding = session.connectedBinding(binding_id);
    if (afterIntakeBinding) {
      onRefill?.({ kind: TitrationRefillEventKind.Progress, binding: afterIntakeBinding, request_id: request.request_id,
        logical_operation_id: request.logical_operation_id, stage: TitrationRefillStep.ReturnToTarget,
        syringe_volume_nl: this.syringeVolume(current.device) });
    }
    const target = prepareTitrationTargetCommit(current, { commit_id: id(), operation_id: id(), parent_node_id: actionProgress.node_id, transfer_node_id: id(),
      correlation: { vision_session_id: actionProgress.vision_session_id } });
    durable(await store.commit(target));
    const transferred = await this.driveTransfer(request.task_id, TransferDirection.Dispense,
      { position_operation_id: target.correlation.operation_id, position_commit_id: target.commit_id },
      () => session.connectedBinding(binding_id) !== null, control);
    if (transferred.status !== DispenseExecutionStatus.Succeeded) {
      const task_status = transferred.task.value.status;
      requireDose(task_status === TaskStatus.Paused || task_status === TaskStatus.Cancelled);
      return { status: TitrationDoseStatus.Controlled, task_status, receipt: transferred.receipt };
    }
    if (control?.completed()) return boundary;
    const opened = await store.openRefillVisionWindow(session, binding_id, request.request_id, transferred.valve_operation_id, this.identity());
    const window = this.window(request.task_id, opened);
    const afterTarget = this.current(request.task_id);
    onRefill?.({ kind: TitrationRefillEventKind.Completed, binding: window.commit.payload.binding, request_id: request.request_id,
      logical_operation_id: request.logical_operation_id, syringe_volume_nl: this.syringeVolume(afterTarget.device), window });
    return { status: TitrationDoseStatus.Refill, receipt, window };
  }
}
