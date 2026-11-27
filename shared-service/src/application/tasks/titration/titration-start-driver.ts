import {
  pausedForTitrationReadiness, TitrationVisionError, TitrationVisionErrorCode, type TitrationVisionInput,
} from "../../actions/titration/index.js";
import { prepareTitrationReadinessControl } from "./titration-readiness-control.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection } from "../../../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, Correlation, WriteResult } from "../../../../../contracts/src/journal.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { ResumeVisionWindowIdentity, VisionWindowIdentity } from "../../../../../contracts/src/vision-window-commit.js";
import type { TitrationBudgetRevisionInput } from "../../../../../contracts/src/titration-budget-revision.js";
import { previewAtomicBudgetRevision } from "../core/prepare-atomic-budget-revision.js";
import type { AtomicBudgetRevisionIdentity } from "../core/prepare-atomic-budget-revision.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { Clock } from "../../../ports/clock.js";
import type { SimulationBusinessPort } from "../../../ports/storage.js";
import type { VisionPort } from "../../../ports/vision.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { prepareTitrationInspectionCommit } from "./titration-inspection-commit.js";
import { prepareTitrationIntakeCommit } from "./titration-intake-commit.js";
import { prepareTitrationTargetCommit } from "./titration-target-commit.js";
import { TitrationTransferDriver } from "./titration-transfer-driver.js";
import { TitrationVisionSession, type VisionCameraProvider } from "./titration-vision-session.js";
import { DispenseExecutionStatus } from "../transfer/shared/index.js";
import type { TitrationTransferOptions } from "./titration-transfer-driver.js";

export interface TitrationStartStore extends SimulationBusinessPort {
  recordVisionReady(session: TitrationVisionSession, binding_id: string): Promise<WriteResult>;
  openVisionWindow(session: TitrationVisionSession, binding_id: string, input: VisionWindowIdentity): Promise<CommitResult>;
  resumeTitrationWindow(session: TitrationVisionSession, binding_id: string, input: ResumeVisionWindowIdentity, authorize: () => boolean): Promise<CommitResult>;
  reviseAndResumeTitration(session: TitrationVisionSession, binding_id: string, input: TitrationBudgetRevisionInput,
    identity: AtomicBudgetRevisionIdentity, authorize: () => boolean): Promise<CommitResult>;
}
export type TitrationStartOptions = TitrationTransferOptions & Readonly<{
  store: TitrationStartStore; vision: VisionPort; clock: Clock; vision_ready_timeout_ms: number; cameras?: VisionCameraProvider;
}>;
export type TitrationStartRequest = Readonly<{
  task_id: string; expected_task_version: number; action_id: string; action_index: number; parent_node_id: string; correlation: Correlation;
}>;
export enum TitrationStartStatus { Ready = "ready", Paused = "paused", Cancelled = "cancelled", Rejected = "rejected", Blocked = "blocked" }
export enum TitrationStartCode {
  Busy = "busy", InvalidState = "invalid_state", StorageUnavailable = "storage_unavailable", TransferFailed = "transfer_failed", ExecutionFailed = "execution_failed",
}
export type TitrationStartResult = Readonly<{ status: TitrationStartStatus.Ready; task: SimulationTaskEntity; session: TitrationVisionSession; binding_id: string }>
  | Readonly<{ status: TitrationStartStatus.Paused | TitrationStartStatus.Cancelled; task: SimulationTaskEntity }>
  | Readonly<{ status: TitrationStartStatus.Rejected | TitrationStartStatus.Blocked; code: TitrationStartCode | TitrationVisionErrorCode }>;
class StartError extends Error { constructor(readonly code: TitrationStartCode, options?: ErrorOptions) { super(code, options); } }
function check(condition: boolean, code = TitrationStartCode.InvalidState): asserts condition { if (!condition) throw new StartError(code); }
function activeActionProgress(task: SimulationTaskEntity, request: TitrationStartRequest) {
  const actionProgress = task.value.progress;
  check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.action_id === request.action_id
    && actionProgress.action_index === request.action_index && actionProgress.node_id === request.parent_node_id);
  return actionProgress;
}
function readinessFailure(code: TitrationVisionErrorCode) {
  if (code === TitrationVisionErrorCode.Timeout) return PauseReason.VisionTimeout;
  if (code === TitrationVisionErrorCode.Unavailable || code === TitrationVisionErrorCode.InvalidReady || code === TitrationVisionErrorCode.ConnectionOccupied)
    return PauseReason.VisionUnavailable;
  return null;
}
export class TitrationStartDriver {
  private readonly transfer: TitrationTransferDriver;
  private active = false;
  constructor(private readonly options: TitrationStartOptions) { this.transfer = new TitrationTransferDriver(options); }
  async execute(input: TitrationStartRequest): Promise<TitrationStartResult> {
    if (this.active) return { status: TitrationStartStatus.Rejected, code: TitrationStartCode.Busy };
    const request = immutableCopy(input);
    this.active = true;
    try { return await this.start(request); }
    catch (error) {
      return { status: TitrationStartStatus.Blocked, code: error instanceof StartError || error instanceof TitrationVisionError ? error.code : TitrationStartCode.ExecutionFailed };
    } finally { this.active = false; }
  }
  private current(task_id: string) {
    const task = this.options.store.readTask(task_id), device = this.options.store.readDevice(this.options.device_id);
    if (task === null || device === null) return null;
    return { task, device, now_ms: this.options.now() };
  }
  private read(task_id: string) {
    const current = this.current(task_id);
    check(current !== null);
    return current;
  }
  private async durable(draft: Parameters<TitrationStartStore["commit"]>[0], authorize?: () => boolean): Promise<void> {
    const result = await this.options.store.commit(draft, authorize);
    check(result.status === WriteStatus.Durable, TitrationStartCode.StorageUnavailable);
  }
  private async start(request: TitrationStartRequest): Promise<TitrationStartResult> {
    const options = this.options, initial = this.read(request.task_id), value = initial.task.value;
    if (value.task_version !== request.expected_task_version || value.action_index !== request.action_index || value.action_ids[value.action_index] !== request.action_id
      || value.plan.move_list[value.action_index]?.action !== ActionType.Titrate || value.progress !== null) {
      return { status: TitrationStartStatus.Rejected, code: TitrationStartCode.InvalidState };
    }
    check(options.authorization().mode === SendAuthorizationMode.Normal, TitrationStartCode.StorageUnavailable);
    const id = options.next_id;
    await this.durable(prepareTitrationInspectionCommit(initial, { commit_id: id(), operation_id: id(), parent_node_id: request.parent_node_id,
      vision_session_id: id(), pause_id: id(), correlation: request.correlation }));
    const checked = this.read(request.task_id), actionProgress = activeActionProgress(checked.task, request);
    if (checked.task.value.status === TaskStatus.Paused) return { status: TitrationStartStatus.Paused, task: checked.task };
    try { return await this.firstWindow(request, checked.task, actionProgress); }
    catch (error) {
      if (!(error instanceof TitrationVisionError) || this.read(request.task_id).task.version !== checked.task.version) throw error;
      const reason = readinessFailure(error.code);
      if (!reason) throw error;
      await this.durable(prepareTitrationReadinessControl(checked.task, { pause_id: id(), reason },
        { commit_id: id(), correlation: { ...request.correlation, operation_id: id() }, now_ms: options.now() }));
      return { status: TitrationStartStatus.Paused, task: this.read(request.task_id).task };
    }
  }
  private firstWindow(request: TitrationStartRequest, task: SimulationTaskEntity, actionProgress: ReturnType<typeof activeActionProgress>,
    resume?: Readonly<{ signal: AbortSignal; authorize: () => boolean; identity: ResumeVisionWindowIdentity }>) {
    const { next_id: id, store, now } = this.options;
    return this.openSession(task, actionProgress, async (session, binding_id) => {
      if (resume) {
        resume.signal.throwIfAborted();
        check(resume.authorize(), TitrationStartCode.StorageUnavailable);
        await this.durable(prepareTitrationReadinessControl(task, null,
          { commit_id: resume.identity.commit_id, correlation: { ...request.correlation, operation_id: resume.identity.operation_id }, now_ms: now() }),
          () => !resume.signal.aborted && resume.authorize() && session.connectedBinding(binding_id) !== null);
      }
      const transfer = await this.positionForDosing(request, session, binding_id);
      if (transfer) return transfer;
      return store.openVisionWindow(session, binding_id, { commit_id: id(), operation_id: id(), dose_epoch: id(), now_ms: now() });
    }, resume ? { signal: resume.signal } : {});
  }
  private async positionForDosing(request: TitrationStartRequest, session: TitrationVisionSession, binding_id: string) {
    const checked = this.read(request.task_id), actionProgress = activeActionProgress(checked.task, request);
    const connected = () => { if (!session.connectedBinding(binding_id)) throw new TitrationVisionError(TitrationVisionErrorCode.Unavailable); };
    connected();
    if (actionProgress.stage === TitrationStage.Source) {
      const intake = await this.intake(request, checked);
      if (intake.status !== DispenseExecutionStatus.Succeeded) {
        return { task: intake.task, status: intake.task.value.status === TaskStatus.Cancelled ? TitrationStartStatus.Cancelled : TitrationStartStatus.Paused } as const;
      }
    }
    connected();
    const target = await this.target(request, this.read(request.task_id));
    if (target.status !== DispenseExecutionStatus.Succeeded) {
      return { task: target.task, status: target.task.value.status === TaskStatus.Cancelled ? TitrationStartStatus.Cancelled : TitrationStartStatus.Paused } as const;
    }
    connected();
    return null;
  }
  private transferIdentity(request: TitrationStartRequest) {
    const id = this.options.next_id;
    return { commit_id: id(), operation_id: id(), transfer_node_id: id(), parent_node_id: request.parent_node_id, correlation: request.correlation };
  }
  private async intake(request: TitrationStartRequest, current: ReturnType<TitrationStartDriver["read"]>) {
    const inventories = current.task.value.snapshot.sources.flatMap(({ source_id }) => {
      const inventory = this.options.store.readInventory(source_id);
      return inventory === null ? [] : [inventory];
    });
    const identity = this.transferIdentity(request);
    await this.durable(prepareTitrationIntakeCommit({ ...current, inventories }, identity));
    return this.driveTransfer(request, identity, TransferDirection.Aspirate);
  }
  private async target(request: TitrationStartRequest, current: ReturnType<TitrationStartDriver["read"]>) {
    const identity = this.transferIdentity(request);
    await this.durable(prepareTitrationTargetCommit(current, identity));
    return this.driveTransfer(request, identity, TransferDirection.Dispense);
  }
  private async driveTransfer(request: TitrationStartRequest, identity: ReturnType<TitrationStartDriver["transferIdentity"]>, direction: TransferDirection) {
    const { task } = this.read(request.task_id), actionProgress = activeActionProgress(task, request);
    const result = await this.transfer.execute({ task_id: task.entity_id, expected_task_version: task.value.task_version, direction,
      identity: { action_id: actionProgress.action_id, action_index: actionProgress.action_index, node_id: identity.transfer_node_id, vision_session_id: actionProgress.vision_session_id },
      position_anchor: { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id }, correlation: request.correlation });
    if ("code" in result) throw new StartError(TitrationStartCode.TransferFailed, { cause: result.code });
    return result;
  }
  async resume(identity: ResumeVisionWindowIdentity, signal: AbortSignal, authorize: () => boolean): Promise<TitrationStartResult> {
    const task = this.read(identity.input.task_id).task, actionProgress = task.value.progress;
    check(task.value.status === TaskStatus.Paused && actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
    check(task.value.task_version === identity.input.expected_task_version && task.value.plan_revision === identity.input.expected_plan_revision
      && task.value.pause?.pause_id === identity.input.pause_id);
    check(this.options.authorization().mode === SendAuthorizationMode.Normal && authorize(), TitrationStartCode.StorageUnavailable);
    if (pausedForTitrationReadiness(task)) {
      const { operation_id, request_id, purpose, session_id } = identity;
      return this.firstWindow({ task_id: task.entity_id, expected_task_version: task.value.task_version,
        action_id: actionProgress.action_id, action_index: actionProgress.action_index, parent_node_id: actionProgress.node_id,
        correlation: { operation_id, request_id, purpose, session_id } }, task, actionProgress, { signal, authorize, identity });
    }
    return this.openSession(task, actionProgress, async (session, binding_id) => {
      signal.throwIfAborted();
      check(authorize(), TitrationStartCode.StorageUnavailable);
      return this.options.store.resumeTitrationWindow(session, binding_id, { ...identity, now_ms: this.options.now() }, () => !signal.aborted && authorize());
    }, { signal });
  }
  async reviseAndResume(input: TitrationBudgetRevisionInput, identity: AtomicBudgetRevisionIdentity,
    signal: AbortSignal, authorize: () => boolean): Promise<TitrationStartResult> {
    check(this.options.authorization().mode === SendAuthorizationMode.Normal && authorize(), TitrationStartCode.StorageUnavailable);
    const preview = (task_id: string) => {
      try { return previewAtomicBudgetRevision(this.read(task_id), input, identity); }
      catch { return null; }
    };
    const candidate = preview(input.task_id);
    check(candidate !== null);
    const { task } = candidate, actionProgress = task.value.progress;
    check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed);
    return this.openSession(task, actionProgress, (session, binding_id) => this.options.store.reviseAndResumeTitration(
      session, binding_id, input, { ...identity, now_ms: this.options.now() }, () => !signal.aborted && authorize(),
    ), { signal, preview });
  }
  private async openSession(task: SimulationTaskEntity, actionProgress: ReturnType<typeof activeActionProgress>,
    commit: (session: TitrationVisionSession, binding_id: string) => Promise<CommitResult | Extract<TitrationStartResult, { task: SimulationTaskEntity; status: TitrationStartStatus.Paused | TitrationStartStatus.Cancelled }>>,
    { signal, preview }: Readonly<{ signal?: AbortSignal; preview?: (task_id: string) => TitrationVisionInput | null }> = {},
  ): Promise<TitrationStartResult> {
    const options = this.options, binding_id = options.next_id();
    signal?.throwIfAborted();
    const session = new TitrationVisionSession({ vision: options.vision, clock: options.clock, service_instance_id: options.service_instance_id,
      vision_ready_timeout_ms: options.vision_ready_timeout_ms, read: preview ?? (task_id => this.current(task_id)),
      ...(options.cameras ? { cameras: options.cameras } : {}) });
    const cancel = () => { session.release(binding_id); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await session.prepare({ task_id: task.entity_id, expected_task_version: task.value.task_version, binding_id,
        identity: { action_id: actionProgress.action_id, action_index: actionProgress.action_index, node_id: actionProgress.node_id, vision_session_id: actionProgress.vision_session_id } });
      if (preview === undefined) {
        const ready = await options.store.recordVisionReady(session, binding_id);
        check(ready.status === WriteStatus.Durable, TitrationStartCode.StorageUnavailable);
      }
      const result = await commit(session, binding_id);
      if ("task" in result) { cancel(); return result; }
      check(result.status === WriteStatus.Durable, TitrationStartCode.StorageUnavailable);
      return { status: TitrationStartStatus.Ready, task: this.read(task.entity_id).task, session, binding_id };
    } catch (error) { cancel(); throw error; }
    finally { signal?.removeEventListener("abort", cancel); }
  }
}
