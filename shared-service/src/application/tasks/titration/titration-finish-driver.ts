import { DeliveredPostCleanDriver } from "../cleaning/clean-drivers.js";
import { CleanDriverStatus, type CleanDriverFailure } from "../cleaning/clean-driver-execution.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { FinalReviewOutcome } from "../../../../../contracts/src/titration-lifecycle-commit.js";
import type { Clock } from "../../../ports/clock.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { settledPumpControl } from "../core/dispense-driver.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import type { TitrationCompletionIdentity } from "../core/complete-titration.js";
import type { TitrationResidueIdentity } from "./prepare-titration-residue.js";
import type { FinalReviewResolutionInput } from "../core/resolve-titration-final-review.js";
import type { TitrationDoseResult } from "./titration-dose-driver.js";
import { TitrationDoseStatus } from "./titration-dose-driver.js";
import { TitrationEndpointLiftExecutor } from "../primitives/position-executors.js";
import type { TitrationVisionSession } from "./titration-vision-session.js";
import type { WaterDispenseExecutorOptions } from "../transfer/water-dispense-execution.js";
import { WaterPositionExecutionStatus } from "../primitives/water-position-execution.js";
import type { WaterPositionBlockedCode, WaterPositionRejectedCode } from "../primitives/water-position-execution.js";

type Review = Extract<TitrationDoseResult, { status: TitrationDoseStatus.FinalReview }>;
type Reply = Readonly<{ final_review_id: string; outcome: FinalReviewOutcome.Completed | FinalReviewOutcome.NeedsMore }>;
export interface TitrationReviewPort {
  review(input: Readonly<{ final_review_id: string; progress_seq: number; deadline_at: string }>, signal: AbortSignal): Promise<Reply>;
}
export interface TitrationFinishStore extends SimulationBusinessPort {
  resolveTitrationFinalReview(session: TitrationVisionSession, binding_id: string, event_id: string, input: FinalReviewResolutionInput): Promise<CommitResult>;
  timeoutTitrationFinalReview(event_id: string, input: Omit<FinalReviewResolutionInput, "outcome">): Promise<CommitResult>;
  checkTitrationResidue(event_id: string, identity: TitrationResidueIdentity): Promise<CommitResult>;
  completeTitration(event_id: string, identity: TitrationCompletionIdentity): Promise<CommitResult>;
}
export type TitrationFinishOptions = WaterDispenseExecutorOptions & Readonly<{ store: TitrationFinishStore; clock: Clock; reviewer: TitrationReviewPort;
  wait_for_control?: (task: SimulationTaskEntity) => Promise<void> }>;
export enum TitrationFinishStatus { Completed = "completed", Paused = "paused", Cancelled = "cancelled", Blocked = "blocked" }
export enum TitrationFinishCode { InvalidState = "invalid_state", InvalidReply = "invalid_reply", VisionUnavailable = "vision_unavailable", WriteRejected = "write_rejected", ExecutionFailed = "execution_failed", Cancelled = "cancelled" }
type Failure = CleanDriverFailure | TitrationFinishCode | WaterPositionBlockedCode | WaterPositionRejectedCode;
export type TitrationFinishResult = Readonly<{ status: TitrationFinishStatus.Completed | TitrationFinishStatus.Paused | TitrationFinishStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: TitrationFinishStatus.Blocked; code: Failure }>;
class FinishError extends Error { constructor(readonly code: Failure) { super(code); } }
function check(condition: boolean, code = TitrationFinishCode.InvalidState): asserts condition { if (!condition) throw new FinishError(code); }
function written(result: CommitResult) {
  check(result.status === WriteStatus.Durable, TitrationFinishCode.WriteRejected);
  return result.receipt;
}
export class TitrationFinishDriver {
  private readonly lift: TitrationEndpointLiftExecutor;
  private active = false;
  constructor(private readonly options: TitrationFinishOptions) { this.lift = new TitrationEndpointLiftExecutor(options); }
  async execute(session: TitrationVisionSession, binding_id: string, review: Review, signal?: AbortSignal): Promise<TitrationFinishResult> {
    if (this.active) return { status: TitrationFinishStatus.Blocked, code: TitrationFinishCode.InvalidState };
    this.active = true;
    try { return await this.run(session, binding_id, review, signal); }
    catch (error) {
      const code = signal?.aborted ? TitrationFinishCode.Cancelled
        : error instanceof FinishError ? error.code : TitrationFinishCode.ExecutionFailed;
      return { status: TitrationFinishStatus.Blocked, code };
    }
    finally { this.active = false; }
  }
  private task(task_id: string): SimulationTaskEntity {
    const task = this.options.store.readTask(task_id);
    check(task !== null);
    return task;
  }
  private async wait(review: Review, progress_seq: number, deadline: number, stop?: AbortSignal): Promise<Readonly<{ outcome: FinalReviewOutcome; now_ms: number }>> {
    stop?.throwIfAborted();
    const { clock, reviewer } = this.options;
    const remaining = deadline - clock.now();
    if (remaining <= 0) return { outcome: FinalReviewOutcome.Timeout, now_ms: clock.now() };
    const controller = new AbortController();
    const signal = stop ? AbortSignal.any([controller.signal, stop]) : controller.signal;
    try {
      const timeout = clock.sleep(remaining, signal).then(() => ({ outcome: FinalReviewOutcome.Timeout, now_ms: Math.max(clock.now(), deadline) }));
      const response = reviewer.review({ final_review_id: review.final_review_id, progress_seq, deadline_at: review.deadline_at }, signal).then(reply => {
        const now_ms = clock.now();
        if (now_ms >= deadline) return { outcome: FinalReviewOutcome.Timeout, now_ms };
        check(reply.final_review_id === review.final_review_id && (reply.outcome === FinalReviewOutcome.Completed || reply.outcome === FinalReviewOutcome.NeedsMore), TitrationFinishCode.InvalidReply);
        return { outcome: reply.outcome, now_ms };
      });
      return await Promise.race([timeout, response]);
    } finally { controller.abort(); }
  }
  private async run(session: TitrationVisionSession, binding_id: string, review: Review, signal?: AbortSignal): Promise<TitrationFinishResult> {
    const binding = session.status().binding;
    check(binding !== null && binding.binding_id === binding_id, TitrationFinishCode.VisionUnavailable);
    const task_id = binding.task_id, progress = this.task(task_id).value.progress;
    check(progress?.action === ActionType.Titrate && progress.stage === TitrationStage.FinalReview && progress.final_review !== null);
    const saved = progress.final_review;
    check(saved.final_review_id === review.final_review_id && saved.deadline_at === review.deadline_at && saved.conclusion === null);
    const { outcome, now_ms } = await this.wait(review, saved.progress_seq, Date.parse(saved.deadline_at), signal);
    signal?.throwIfAborted();
    const { next_id: id, store } = this.options;
    const input = { commit_id: id(), operation_id: id(), final_review_id: saved.final_review_id, pause_id: outcome === FinalReviewOutcome.Completed ? null : id(), now_ms };
    const resolved = outcome === FinalReviewOutcome.Timeout ? await store.timeoutTitrationFinalReview(review.start_event_id, input)
      : await store.resolveTitrationFinalReview(session, binding_id, review.start_event_id, { ...input, outcome });
    const endpoint = written(resolved).event_id;
    if (outcome !== FinalReviewOutcome.Completed) return { status: TitrationFinishStatus.Paused, task: this.task(task_id) };
    return this.finishEndpoint(task_id, endpoint, signal);
  }
  async finishEndpoint(task_id: string, endpoint: string, signal?: AbortSignal): Promise<TitrationFinishResult> {
    const { next_id: id, store, now } = this.options;
    written(await store.checkTitrationResidue(endpoint, { commit_id: id(), operation_id: id(), pause_id: id(), now_ms: now() }));
    const task = this.task(task_id);
    if (task.value.status === TaskStatus.Paused) return { status: TitrationFinishStatus.Paused, task };
    return this.continueEndpoint(task, endpoint, signal);
  }
  async continueEndpoint(task: SimulationTaskEntity, endpoint: string, signal?: AbortSignal): Promise<TitrationFinishResult> {
    try { return await this.completeEndpoint(task, endpoint, signal); }
    catch (failure) { return { status: TitrationFinishStatus.Blocked, code: failure instanceof FinishError ? failure.code : TitrationFinishCode.ExecutionFailed }; }
  }
  private async completeEndpoint(task: SimulationTaskEntity, endpoint: string, signal?: AbortSignal): Promise<TitrationFinishResult> {
    const { store, now, next_id: id } = this.options, task_id = task.entity_id;
    signal?.throwIfAborted();
    const controlled = await this.raise(task);
    if (controlled) return controlled;
    const clean = this.task(task_id).value.progress;
    if (clean?.action === ActionType.Titrate && clean.clean_progress) {
      const driver = new DeliveredPostCleanDriver(this.options);
      for (;;) {
        signal?.throwIfAborted();
        const current = this.task(task_id);
        const step = await driver.execute({ task_id, expected_task_version: current.value.task_version,
          identity: { action_id: clean.action_id, action_index: clean.action_index, node_id: clean.clean_progress.node_id, vision_session_id: clean.vision_session_id },
          correlation: { vision_session_id: clean.vision_session_id } });
        if (step.status === CleanDriverStatus.Succeeded) break;
        if (step.status === CleanDriverStatus.Paused || step.status === CleanDriverStatus.Cancelled)
          return { task: step.task, status: step.status === CleanDriverStatus.Paused ? TitrationFinishStatus.Paused : TitrationFinishStatus.Cancelled };
        if ("code" in step) throw new FinishError(step.code);
        check(step.status === CleanDriverStatus.Waiting);
        await this.options.clock.sleep(step.remaining_ms, signal);
      }
    }
    written(await store.completeTitration(endpoint, { commit_id: id(), operation_id: id(), now_ms: now() }));
    return { status: TitrationFinishStatus.Completed, task: this.task(task_id) };
  }
  private async raise(task: SimulationTaskEntity): Promise<TitrationFinishResult | null> {
    const actionProgress = task.value.progress, { store, device_id, next_id: id } = this.options, device = store.readDevice(device_id);
    check(actionProgress?.action === ActionType.Titrate && actionProgress.stage === TitrationStage.PostClean && device !== null);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: actionProgress.action_id, action_index: actionProgress.action_index, node_id: actionProgress.node_id, vision_session_id: actionProgress.vision_session_id },
      correlation: { vision_session_id: actionProgress.vision_session_id } };
    const needsMotion = !isAxisAtPosition(device, DeviceResource.Z, 0);
    const result = needsMotion
      ? await this.lift.execute({ ...request, execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() })
      : await this.lift.advance({ ...request, operation_id: id(), commit_id: id() });
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new FinishError(result.code);
    return needsMotion ? this.afterLift(task, result.receipt, device.value.communication_generation) : null;
  }
  private async afterLift(before: SimulationTaskEntity, receipt: DurableReceipt, generation: string | null): Promise<TitrationFinishResult | null> {
    const { store, device, authorization, wait_for_control } = this.options;
    if (!wait_for_control) return null;
    const ready = () => {
      const gate = authorization();
      check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === receipt.storage_epoch
        && device.snapshot().communication_generation === generation);
    };
    const outcome = await settledPumpControl(id => store.readTask(id), ready, wait_for_control)(before, receipt);
    if (typeof outcome !== "number") {
      const status = outcome.task.value.status === TaskStatus.Cancelled ? TitrationFinishStatus.Cancelled : TitrationFinishStatus.Paused;
      return { status, task: outcome.task };
    }
    const current = this.task(before.entity_id);
    check(current.version === before.version + outcome && current.value.task_version === before.value.task_version + outcome);
    return null;
  }
}
