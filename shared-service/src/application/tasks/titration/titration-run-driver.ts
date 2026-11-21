import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import { pauseTitrationVisionWindow } from "../core/pause-titration-vision-window.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { SavedTitrationSegment, TitrationSegmentRequest } from "../../../../../contracts/src/titration-segment.js";
import type { TitrationBrakeControl } from "./titration-segment-execution.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import { VisionRunControlKind } from "../../../../../contracts/src/vision-run-control.js";
import type { VisionRunNotice } from "../../../../../contracts/src/vision-run-control.js";
import type { ResumeVisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import type { TitrationBudgetRevisionInput } from "../../../../../contracts/src/titration-budget-revision.js";
import type { AtomicBudgetRevisionIdentity } from "../core/prepare-atomic-budget-revision.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { sameVisionScope } from "../../../domain/vision-binding.js";
import { TitrationDoseDriver, TitrationDoseStatus } from "./titration-dose-driver.js";
import type { TitrationDoseOptions, TitrationDoseResult } from "./titration-dose-driver.js";
import { TitrationFinishDriver, TitrationFinishStatus } from "./titration-finish-driver.js";
import type { TitrationFinishOptions, TitrationFinishResult, TitrationReviewPort } from "./titration-finish-driver.js";
import { TitrationStartDriver, TitrationStartStatus } from "./titration-start-driver.js";
import type { TitrationStartOptions, TitrationStartRequest, TitrationStartResult } from "./titration-start-driver.js";
import type { SavedVisionControl, TitrationVisionControlInput } from "./record-titration-vision-control.js";
import type { TitrationVisionSession } from "./titration-vision-session.js";

export type TitrationRunWindow = Readonly<{ binding: VisionBinding; dose_epoch: string; progress_seq: number;
  budget_nl: string; used_steps: string; reserved_steps: string }>;
export type TitrationRunBrake = Readonly<{ control: TitrationBrakeControl; finish(segment: SavedTitrationSegment | null): void }>;
export type TitrationRunDose = Pick<TitrationSegmentRequest, "request_id" | "logical_operation_id" | "volume_ml">
  & Readonly<{ brake?: TitrationRunBrake }>;
export interface TitrationRunVision extends TitrationReviewPort {
  nextDose(window: TitrationRunWindow, signal: AbortSignal): Promise<TitrationRunDose>;
  watchControl?(binding: VisionBinding, accept: (notice: VisionRunNotice, respond: ControlReply) => boolean): () => void;
}
type ControlReply = (result: SavedVisionControl | null) => void;
export type TitrationRunOptions = TitrationStartOptions & TitrationDoseOptions & Omit<TitrationFinishOptions, "reviewer"> & Readonly<{
  client: TitrationRunVision; stopIdle?: () => Promise<void>; control_signal?: AbortSignal;
  saveVisionControl?: (session: TitrationVisionSession, binding_id: string, input: TitrationVisionControlInput) => Promise<SavedVisionControl | null>;
}>;
export enum TitrationRunStatus { Blocked = "blocked", ControlInterrupted = "control_interrupted" }
export enum TitrationRunCode {
  Busy = "busy", Cancelled = "cancelled", InvalidWindow = "invalid_window", VisionUnavailable = "vision_unavailable",
  RefillRequired = "refill_required", HistoricalRequest = "historical_request", PauseNotDurable = "pause_not_durable",
}
export type ReadyTitrationRun = Extract<TitrationStartResult, { status: TitrationStartStatus.Ready }>;
type Ready = ReadyTitrationRun;
type DoseFailure = Extract<TitrationDoseResult, { status: TitrationDoseStatus.Rejected | TitrationDoseStatus.Blocked }>;
export type TitrationRunResult = Exclude<TitrationStartResult, Ready> | TitrationFinishResult | DoseFailure
  | Readonly<{ status: TitrationRunStatus.ControlInterrupted; task_status: TaskStatus.Paused | TaskStatus.Cancelled }>
  | Readonly<{ status: TitrationRunStatus.Blocked; code: TitrationRunCode }>;
class RunError extends Error { constructor(readonly code: TitrationRunCode) { super(code); } }
class RunVisionControl {
  private readonly waiting = new AbortController();
  private readonly braking = new AbortController();
  private current: Readonly<{ notice: VisionRunNotice; respond: ControlReply }> | undefined;
  private answered = false;

  accept(notice: VisionRunNotice, respond: ControlReply): boolean {
    if (this.current) return !this.answered && sameValue(this.current.notice, notice);
    this.current = { notice, respond };
    this.waiting.abort();
    if (notice.kind === VisionRunControlKind.Completed) this.braking.abort();
    return true;
  }
  get notice(): VisionRunNotice | undefined { return this.current?.notice; }
  received(): boolean { return this.current !== undefined; }
  completed(): boolean { return this.current?.notice.kind === VisionRunControlKind.Completed; }
  wait(signal: AbortSignal): AbortSignal { return AbortSignal.any([signal, this.waiting.signal]); }
  brake(active?: TitrationBrakeControl): TitrationBrakeControl {
    return { ...active, signal: active ? AbortSignal.any([active.signal, this.braking.signal]) : this.braking.signal,
      stopBeforeSend: this.waiting.signal };
  }
  reply(result: Parameters<ControlReply>[0]): void {
    if (this.answered || !this.current) return;
    this.answered = true;
    this.current.respond(result);
  }
}
function readWindow(task: SimulationTaskEntity | null, binding: VisionBinding, dose_epoch: string): TitrationRunWindow {
  const actionProgress = task?.value.progress;
  if (!task || actionProgress?.action !== ActionType.Titrate || actionProgress.completed || actionProgress.stage !== TitrationStage.Vision
    || actionProgress.dose_epoch !== dose_epoch || actionProgress.vision_session_id !== binding.vision_session_id
    || actionProgress.action_id !== binding.action_id || actionProgress.plan_revision !== binding.plan_revision) {
    throw new RunError(TitrationRunCode.InvalidWindow);
  }
  return immutableCopy({ binding, dose_epoch, progress_seq: task.value.progress_seq,
    budget_nl: actionProgress.budget_nl, used_steps: actionProgress.used_steps, reserved_steps: actionProgress.reserved_steps });
}
export class TitrationRunDriver {
  private readonly start: TitrationStartDriver;
  private readonly dose: TitrationDoseDriver;
  private readonly finish: TitrationFinishDriver;
  private active = false;
  constructor(private readonly options: TitrationRunOptions) {
    this.start = new TitrationStartDriver(options);
    this.dose = new TitrationDoseDriver(options);
    this.finish = new TitrationFinishDriver({ ...options, reviewer: options.client });
  }
  resume(identity: ResumeVisionWindowIdentity, signal: AbortSignal, authorize: () => boolean): Promise<TitrationStartResult> {
    return this.start.resume(identity, signal, authorize);
  }
  reviseAndResume(input: TitrationBudgetRevisionInput, identity: AtomicBudgetRevisionIdentity, signal: AbortSignal, authorize: () => boolean): Promise<TitrationStartResult> {
    return this.start.reviseAndResume(input, identity, signal, authorize);
  }
  execute(input: TitrationStartRequest, signal: AbortSignal): Promise<TitrationRunResult> {
    return this.executeFrom(async () => { signal.throwIfAborted(); return this.start.execute(input); }, signal);
  }
  continueEndpoint(task: SimulationTaskEntity, endpoint: string, signal: AbortSignal): Promise<TitrationRunResult> {
    return this.finish.continueEndpoint(task, endpoint, signal);
  }
  continueResumed(ready: Ready, signal: AbortSignal): Promise<TitrationRunResult> {
    return this.executeFrom(async () => ready, signal);
  }
  private async executeFrom(prepare: () => Promise<TitrationStartResult>, signal: AbortSignal): Promise<TitrationRunResult> {
    if (this.active) return { status: TitrationRunStatus.Blocked, code: TitrationRunCode.Busy };
    this.active = true;
    let ready: Ready | undefined;
    let unwatch: (() => void) | undefined;
    const visionControl = new RunVisionControl();
    try {
      const started = await prepare();
      if (started.status !== TitrationStartStatus.Ready) return started;
      ready = started;
      const { control_signal } = this.options;
      const waitSignal = control_signal ? AbortSignal.any([signal, control_signal]) : signal;
      if (this.options.saveVisionControl && this.options.client.watchControl) {
        const binding = ready.session.connectedBinding(ready.binding_id);
        if (!binding) throw new RunError(TitrationRunCode.VisionUnavailable);
        unwatch = this.options.client.watchControl(binding, (notice, respond) =>
          !waitSignal.aborted && this.visionControlAllowed(binding.task_id) && visionControl.accept(notice, respond));
      }
      const outcome = await this.run(ready, waitSignal, visionControl);
      return this.windowControlOutcome(ready.task.entity_id) ?? outcome;
    } catch (error) {
      const controlled = ready && this.windowControlOutcome(ready.task.entity_id);
      if (controlled) return controlled;
      const code = signal.aborted ? TitrationRunCode.Cancelled
        : error instanceof RunError ? error.code : TitrationRunCode.VisionUnavailable;
      return { status: TitrationRunStatus.Blocked, code };
    } finally {
      visionControl.reply(null);
      unwatch?.();
      ready?.session.release(ready.binding_id);
      this.active = false;
    }
  }
  private visionControlAllowed(task_id: string): boolean {
    const task = this.options.store.readTask(task_id)?.value, progress = task?.progress;
    return task?.status === TaskStatus.Running && progress?.action === ActionType.Titrate
      && (progress.stage === TitrationStage.Vision || progress.stage === TitrationStage.Refill || progress.stage === TitrationStage.FinalReview);
  }
  private windowControlOutcome(task_id: string): Extract<TitrationRunResult, { status: TitrationRunStatus.ControlInterrupted }> | null {
    if (!this.options.control_signal?.aborted) return null;
    const task_status = this.options.store.readTask(task_id)?.value.status;
    return task_status === TaskStatus.Paused || task_status === TaskStatus.Cancelled
      ? { status: TitrationRunStatus.ControlInterrupted, task_status } : null;
  }
  private async run(ready: Ready, signal: AbortSignal, control: RunVisionControl): Promise<TitrationRunResult> {
    for (;;) {
      signal.throwIfAborted();
      if (control.received()) return this.applyVisionControl(ready, control, signal);
      let next: Awaited<ReturnType<TitrationRunDriver["nextRequest"]>>;
      try { next = await this.nextRequest(ready, control.wait(signal)); }
      catch (error) {
        if (control.received() && !signal.aborted) return this.applyVisionControl(ready, control, signal);
        if (!signal.aborted && ready.session.connectedBinding(ready.binding_id) === null) await this.pauseWindow(ready.task.entity_id);
        throw error;
      }
      const step = await this.executeDose(ready, next.request, signal, control, next.brake);
      if (step.status === TitrationDoseStatus.Segment || step.status === TitrationDoseStatus.Refill || step.status === TitrationDoseStatus.Boundary) continue;
      if (step.status === TitrationDoseStatus.Controlled) return { status: TitrationRunStatus.ControlInterrupted, task_status: step.task_status };
      if (step.status === TitrationDoseStatus.FinalReview) {
        const reviewed = await this.finish.execute(ready.session, ready.binding_id, step, control.wait(signal));
        return control.received() && !signal.aborted ? this.applyVisionControl(ready, control, signal) : reviewed;
      }
      if ("code" in step) return step;
      const code = step.status === TitrationDoseStatus.Historical ? TitrationRunCode.HistoricalRequest : TitrationRunCode.RefillRequired;
      return { status: TitrationRunStatus.Blocked, code };
    }
  }
  private async applyVisionControl(ready: Ready, control: RunVisionControl, signal: AbortSignal): Promise<TitrationRunResult> {
    const { saveVisionControl, store, next_id, now } = this.options, notice = control.notice, task_id = ready.task.entity_id;
    if (!saveVisionControl || !notice) throw new RunError(TitrationRunCode.VisionUnavailable);
    const result = await saveVisionControl(ready.session, ready.binding_id, { control: notice, commit_id: next_id(), operation_id: next_id(),
      pause_id: control.completed() ? null : next_id(), now_ms: now() });
    const task = store.readTask(task_id);
    if (!result || !task) throw new RunError(TitrationRunCode.PauseNotDurable);
    control.reply(result);
    if (task.value.status === TaskStatus.Paused) return { status: TitrationFinishStatus.Paused, task };
    return this.finish.finishEndpoint(task_id, result.event_id, signal);
  }
  private async executeDose(ready: Ready, request: TitrationSegmentRequest, signal: AbortSignal, control: RunVisionControl, brake?: TitrationRunBrake): Promise<TitrationDoseResult> {
    try {
      signal.throwIfAborted();
      return await this.dose.execute(ready, request, control.brake(brake?.control), control);
    } finally {
      if (brake) brake.finish(this.options.store.readTitrationSegment(request.request_id));
    }
  }
  private async pauseWindow(task_id: string): Promise<void> {
    const { store, device_id, stopIdle, next_id, now } = this.options;
    if (!stopIdle) return;
    const window = store.readLatestVisionWindow(task_id);
    if (!window) return;
    await stopIdle().catch(() => undefined);
    const task = store.readTask(task_id), device = store.readDevice(device_id);
    if (!task || !device) return;
    const draft = pauseTitrationVisionWindow(task, device, window, {
      commit_id: next_id(), operation_id: next_id(), pause_id: next_id(), now_ms: now(),
    });
    if (draft && (await store.commit(draft)).status !== WriteStatus.Durable) throw new RunError(TitrationRunCode.PauseNotDurable);
  }
  private async nextRequest({ task, session, binding_id }: Ready, signal: AbortSignal) {
    const { store, client } = this.options, task_id = task.entity_id;
    const saved = store.readLatestVisionWindow(task_id);
    if (!saved) throw new RunError(TitrationRunCode.InvalidWindow);
    const { binding, dose_epoch } = saved.commit.payload;
    if (!sameVisionScope(binding, session.connectedBinding(binding_id))) throw new RunError(TitrationRunCode.VisionUnavailable);
    const { request_id, logical_operation_id, volume_ml, brake } = await client.nextDose(readWindow(store.readTask(task_id), binding, dose_epoch), signal);
    const request: TitrationSegmentRequest = { request_id, logical_operation_id, volume_ml, dose_epoch, task_id,
      service_instance_id: binding.service_instance_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id,
      plan_revision: binding.plan_revision };
    return { request, brake };
  }
}
