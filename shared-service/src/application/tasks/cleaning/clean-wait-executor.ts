import { ActionType } from "../../../../../contracts/src/plan.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { Correlation, DurableReceipt } from "../../../../../contracts/src/journal.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { CleanPositionError } from "../../actions/pre-clean-context.js";
import { PumpContextError } from "../../actions/water-pump-context.js";
import type { ActionIdentity } from "../../actions/action-command.js";
import { CleanWaitDecisionKind, prepareCleanWait } from "./clean-wait.js";
import type { CleanWaitInput, CleanWaitDecision } from "./clean-wait.js";
import type { WaterPumpExecutorOptions } from "../primitives/water-pump-execution.js";

export enum CleanWaitStatus { Waiting = "waiting", Succeeded = "succeeded", Rejected = "rejected", Blocked = "blocked" }
export enum CleanWaitCode { InvalidState = "invalid_state", ExecutorBusy = "executor_busy", ExecutorBlocked = "executor_blocked",
  StorageUnavailable = "storage_unavailable", CommitNotDurable = "commit_not_durable", StorageEpochChanged = "storage_epoch_changed", ExecutionFailed = "execution_failed" }
type BlockedCode = CleanWaitCode.StorageUnavailable | CleanWaitCode.CommitNotDurable | CleanWaitCode.StorageEpochChanged | CleanWaitCode.ExecutionFailed;
export type CleanWaitAction = ActionType.Add | ActionType.Clean | ActionType.Dropwise | ActionType.Titrate;
export type CleanWaitRequest<A extends CleanWaitAction = ActionType.Add> = Readonly<{ task_id: string; expected_task_version: number; identity: ActionIdentity<A>;
  commit_id: string; operation_id: string; correlation: Correlation }>;
export type CleanWaitResult = Readonly<{ status: CleanWaitStatus.Waiting; deadline_at: string; remaining_ms: number }>
  | Readonly<{ status: CleanWaitStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: CleanWaitStatus.Rejected; code: CleanWaitCode.InvalidState | CleanWaitCode.ExecutorBusy }>
  | Readonly<{ status: CleanWaitStatus.Blocked; code: BlockedCode | CleanWaitCode.ExecutorBlocked }>;
type Options = Pick<WaterPumpExecutorOptions, "store" | "device_id" | "authorization" | "now">;
const validId = createValidator(Uuid);
export class CleanWaitExecutor<A extends CleanWaitAction = ActionType.Add> {
  private active = false;
  private blocked: BlockedCode | null = null;
  private readonly options: Options;
  constructor(options: Options) { this.options = { ...options }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: CleanWaitRequest<A>): Promise<CleanWaitResult> {
    if (this.blocked !== null) return { status: CleanWaitStatus.Blocked, code: CleanWaitCode.ExecutorBlocked };
    if (this.active) return { status: CleanWaitStatus.Rejected, code: CleanWaitCode.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    catch { return this.block(CleanWaitCode.ExecutionFailed); }
    finally { this.active = false; }
  }
  protected matches(task: SimulationTaskEntity, request: CleanWaitRequest<A>): boolean {
    const progress = task.value.progress;
    return progress?.action === ActionType.Add && !progress.completed && task.value.task_version === request.expected_task_version
      && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index && progress.clean_progress?.node_id === request.identity.node_id;
  }
  protected preparationRejected(error: unknown): boolean { return error instanceof CleanPositionError || error instanceof PumpContextError; }
  protected decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareCleanWait(input, commit_id, correlation); }
  private prepare(request: CleanWaitRequest<A>) {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device || !this.matches(task, request) || ![request.commit_id, request.operation_id].every(id => validId(id).valid)) return null;
    const inventory = this.options.store.readInventory(task.value.snapshot.bindings.syringe_clean); if (!inventory) return null;
    try { return this.decide({ task, device, inventories: [inventory], now_ms: this.options.now() }, request.commit_id, { ...request.correlation, operation_id: request.operation_id }); }
    catch (error) { if (this.preparationRejected(error)) return null; throw error; }
  }
  private async run(request: CleanWaitRequest<A>): Promise<CleanWaitResult> {
    const gate = this.options.authorization(); if (gate.mode !== SendAuthorizationMode.Normal) return this.block(CleanWaitCode.StorageUnavailable);
    const decision = this.prepare(request); if (!decision) return { status: CleanWaitStatus.Rejected, code: CleanWaitCode.InvalidState };
    if (decision.kind === CleanWaitDecisionKind.Waiting) return { status: CleanWaitStatus.Waiting, deadline_at: decision.deadline_at, remaining_ms: decision.remaining_ms };
    const result = await this.options.store.commit(decision.draft);
    if (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted) return this.block(CleanWaitCode.CommitNotDurable);
    const current = this.options.authorization();
    if (current.mode !== SendAuthorizationMode.Normal || current.storage_epoch !== gate.storage_epoch || result.receipt.storage_epoch !== gate.storage_epoch) return this.block(CleanWaitCode.StorageEpochChanged);
    return { status: CleanWaitStatus.Succeeded, receipt: structuredClone(result.receipt) };
  }
  private block(code: BlockedCode): CleanWaitResult { this.blocked = code; return { status: CleanWaitStatus.Blocked, code }; }
}
