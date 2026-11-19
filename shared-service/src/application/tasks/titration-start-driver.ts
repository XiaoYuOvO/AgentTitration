import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { TransferDirection } from "../../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, Correlation, WriteResult } from "../../../../contracts/src/journal.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import type { VisionWindowIdentity } from "../../../../contracts/src/vision-window-commit.js";
import { immutableCopy } from "../../domain/collections.js";
import type { Clock } from "../../ports/clock.js";
import type { SimulationBusinessPort } from "../../ports/storage.js";
import type { VisionPort } from "../../ports/vision.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { TitrationVisionError, TitrationVisionErrorCode } from "../actions/titration-vision-context.js";
import { prepareTitrationInspectionCommit } from "./titration-inspection-commit.js";
import { prepareTitrationIntakeCommit } from "./titration-intake-commit.js";
import { prepareTitrationTargetCommit } from "./titration-target-commit.js";
import { TitrationTransferDriver } from "./titration-transfer-driver.js";
import { TitrationVisionSession } from "./titration-vision-session.js";
import { WaterDispenseExecutionStatus } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

export interface TitrationStartStore extends SimulationBusinessPort {
  recordVisionReady(session: TitrationVisionSession, binding_id: string): Promise<WriteResult>;
  openVisionWindow(session: TitrationVisionSession, binding_id: string, input: VisionWindowIdentity): Promise<CommitResult>;
}
export type TitrationStartOptions = WaterDispenseExecutorOptions & Readonly<{
  store: TitrationStartStore; vision: VisionPort; clock: Clock; vision_ready_timeout_ms: number;
}>;
export type TitrationStartRequest = Readonly<{
  task_id: string; expected_task_version: number; action_id: string; action_index: number; parent_node_id: string; correlation: Correlation;
}>;
export enum TitrationStartStatus { Ready = "ready", Paused = "paused", Rejected = "rejected", Blocked = "blocked" }
export enum TitrationStartCode {
  Busy = "busy", InvalidState = "invalid_state", StorageUnavailable = "storage_unavailable", TransferFailed = "transfer_failed", ExecutionFailed = "execution_failed",
}
export type TitrationStartResult = Readonly<{ status: TitrationStartStatus.Ready; task: SimulationTaskEntity; session: TitrationVisionSession; binding_id: string }>
  | Readonly<{ status: TitrationStartStatus.Paused; task: SimulationTaskEntity }>
  | Readonly<{ status: TitrationStartStatus.Rejected | TitrationStartStatus.Blocked; code: TitrationStartCode | TitrationVisionErrorCode }>;
class StartError extends Error { constructor(readonly code: TitrationStartCode, options?: ErrorOptions) { super(code, options); } }
function check(condition: boolean, code = TitrationStartCode.InvalidState): asserts condition { if (!condition) throw new StartError(code); }
function activeParent(task: SimulationTaskEntity, request: TitrationStartRequest) {
  const parent = task.value.progress;
  check(parent?.action === ActionType.Titrate && !parent.completed && parent.action_id === request.action_id
    && parent.action_index === request.action_index && parent.node_id === request.parent_node_id);
  return parent;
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
  private async durable(draft: Parameters<TitrationStartStore["commit"]>[0]): Promise<void> {
    const result = await this.options.store.commit(draft);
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
    const checked = this.read(request.task_id), parent = activeParent(checked.task, request);
    if (checked.task.value.status === TaskStatus.Paused) return { status: TitrationStartStatus.Paused, task: checked.task };
    if (parent.stage === TitrationStage.Source) await this.intake(request, checked);
    await this.target(request, this.read(request.task_id));
    return this.open(request);
  }
  private transferIdentity(request: TitrationStartRequest) {
    const id = this.options.next_id;
    return { commit_id: id(), operation_id: id(), transfer_node_id: id(), parent_node_id: request.parent_node_id, correlation: request.correlation };
  }
  private async intake(request: TitrationStartRequest, current: ReturnType<TitrationStartDriver["read"]>): Promise<void> {
    const inventories = current.task.value.snapshot.sources.flatMap(({ source_id }) => {
      const inventory = this.options.store.readInventory(source_id);
      return inventory === null ? [] : [inventory];
    });
    const identity = this.transferIdentity(request);
    await this.durable(prepareTitrationIntakeCommit({ ...current, inventories }, identity));
    await this.driveTransfer(request, identity, TransferDirection.Aspirate);
  }
  private async target(request: TitrationStartRequest, current: ReturnType<TitrationStartDriver["read"]>): Promise<void> {
    const identity = this.transferIdentity(request);
    await this.durable(prepareTitrationTargetCommit(current, identity));
    await this.driveTransfer(request, identity, TransferDirection.Dispense);
  }
  private async driveTransfer(request: TitrationStartRequest, identity: ReturnType<TitrationStartDriver["transferIdentity"]>, direction: TransferDirection): Promise<void> {
    const { task } = this.read(request.task_id), parent = activeParent(task, request);
    const result = await this.transfer.execute({ task_id: task.entity_id, expected_task_version: task.value.task_version, direction,
      identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: identity.transfer_node_id, vision_session_id: parent.vision_session_id },
      position_anchor: { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id }, correlation: request.correlation });
    if (result.status !== WaterDispenseExecutionStatus.Succeeded) throw new StartError(TitrationStartCode.TransferFailed, { cause: result.code });
  }
  private async open(request: TitrationStartRequest): Promise<TitrationStartResult> {
    const options = this.options, id = options.next_id, binding_id = id(), { task } = this.read(request.task_id), parent = activeParent(task, request);
    const session = new TitrationVisionSession({ vision: options.vision, clock: options.clock, service_instance_id: options.service_instance_id,
      vision_ready_timeout_ms: options.vision_ready_timeout_ms, read: task_id => this.current(task_id) });
    try {
      await session.prepare({ task_id: task.entity_id, expected_task_version: task.value.task_version, binding_id,
        identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.node_id, vision_session_id: parent.vision_session_id } });
      const ready = await options.store.recordVisionReady(session, binding_id);
      check(ready.status === WriteStatus.Durable, TitrationStartCode.StorageUnavailable);
      const opened = await options.store.openVisionWindow(session, binding_id, { commit_id: id(), operation_id: id(), dose_epoch: id(), now_ms: options.now() });
      check(opened.status === WriteStatus.Durable, TitrationStartCode.StorageUnavailable);
      return { status: TitrationStartStatus.Ready, task: this.read(task.entity_id).task, session, binding_id };
    } catch (error) { session.release(binding_id); throw error; }
  }
}
