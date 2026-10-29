import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { TaskCommitOperation, TaskCommitPhase } from "../../../../contracts/src/task-commit.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
export enum LocalTaskRunStatus {
  Published = "published",
  Unchanged = "unchanged",
  Rejected = "rejected",
  Blocked = "blocked",
}
import type { LocalTaskPayload } from "../../../../contracts/src/task-commit.js";
import type { BusinessCommitDraft, Correlation, DurableReceipt, StorageFault } from "../../../../contracts/src/journal.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import type { BusinessCommitPort } from "../../ports/storage.js";
import type { ActionContext } from "../actions/action-command.js";
import type { ActionRegistry } from "../actions/action-registry.js";
import { LocalTaskTransitionError, transitionLocalTask } from "./local-task-transition.js";
import type { LocalTaskOperation } from "./local-task-transition.js";

export type LocalTaskRequest = Readonly<{ operation: LocalTaskOperation; commit_id: string; correlation: Correlation }>;
type StorageGate = Readonly<{ writable: boolean; storage_epoch: number }>;
export type LocalTaskRunnerOptions = Readonly<{
  initial_task: SimulationTaskEntity;
  registry: ActionRegistry;
  context: (task: SimulationTaskEntity) => Omit<ActionContext, "task">;
  commits: BusinessCommitPort<SimulationTaskEntity, LocalTaskPayload>;
  storage: () => StorageGate;
  max_pending?: number;
}>;
export type LocalTaskRunResult =
  | Readonly<{ status: LocalTaskRunStatus.Published; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: LocalTaskRunStatus.Unchanged; task: SimulationTaskEntity }>
  | Readonly<{ status: LocalTaskRunStatus.Rejected; code: string }>
  | Readonly<{ status: LocalTaskRunStatus.Blocked; code: string; fault: StorageFault | null }>;

export class LocalTaskRunner {
  private readonly options: LocalTaskRunnerOptions;
  private readonly limit: number;
  private readonly definition: ValidatedTaskDefinition;
  private task: SimulationTaskEntity;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private frozen = false;

  constructor(options: LocalTaskRunnerOptions) {
    this.options = { ...options };
    this.limit = options.max_pending ?? 128;
    const definition = Number.isSafeInteger(this.limit) && this.limit >= 1 ? ValidatedTaskDefinition.create(options.initial_task) : undefined;
    if (definition === undefined) throw new Error("Invalid local task runner configuration.");
    this.definition = definition;
    this.task = structuredClone(options.initial_task);
  }

  status(): Readonly<{ task: SimulationTaskEntity; pending: number; frozen: boolean }> {
    return { task: structuredClone(this.task), pending: this.pending, frozen: this.frozen };
  }

  execute(request: LocalTaskRequest): Promise<LocalTaskRunResult> {
    if (this.frozen) return Promise.resolve(this.block("STORAGE_UNAVAILABLE"));
    if (this.pending >= this.limit) return Promise.resolve({ status: LocalTaskRunStatus.Rejected, code: "QUEUE_FULL" });
    let snapshot: LocalTaskRequest;
    try { snapshot = structuredClone(request); }
    catch { return Promise.resolve({ status: LocalTaskRunStatus.Rejected, code: "INVALID_REQUEST" }); }
    this.pending += 1;
    const result = this.tail.then(() => this.run(snapshot));
    this.tail = result.then(() => { this.pending -= 1; }, () => { this.pending -= 1; });
    return result;
  }

  private async run(request: LocalTaskRequest): Promise<LocalTaskRunResult> {
    if (this.frozen) return this.block("STORAGE_UNAVAILABLE");
    const gate = this.gate();
    if (!gate?.writable || !Number.isSafeInteger(gate.storage_epoch) || gate.storage_epoch < 1) return this.block("STORAGE_UNAVAILABLE");
    let candidate;
    try {
      const current = structuredClone(this.task);
      candidate = transitionLocalTask({ ...this.options.context(current), task: current }, request.operation, this.options.registry, this.definition);
    } catch (error) {
      return { status: LocalTaskRunStatus.Rejected, code: error instanceof LocalTaskTransitionError ? error.code : "INVALID_TRANSITION" };
    }
    if (candidate === null) return { status: LocalTaskRunStatus.Unchanged, task: structuredClone(this.task) };
    const publication = structuredClone(candidate.task);
    const draft: BusinessCommitDraft<SimulationTaskEntity, LocalTaskPayload> = {
      event_type: candidate.event_type, correlation: request.correlation, commit_id: request.commit_id,
      input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: EntityKind.Task, entity_id: this.task.entity_id, expected_version: this.task.version, replacement: candidate.task }],
      payload: candidate.event_type === JournalEventType.EffectCommitted
        ? { operation: TaskCommitOperation.Advance, phase: TaskCommitPhase.Progress, action_result: candidate.action_result }
        : { operation: request.operation.kind, phase: null, action_result: candidate.action_result },
    };
    let result;
    try { result = await this.options.commits.commit(draft); }
    catch { return this.block("COMMIT_OUTCOME_UNKNOWN"); }
    if (result.status === WriteStatus.StorageFault) return this.block("STORAGE_FAULT", result);
    const after = this.gate();
    if (!after?.writable || after.storage_epoch !== gate.storage_epoch) return this.block("STALE_STORAGE_EPOCH");
    if (result.status === WriteStatus.Rejected) return { status: LocalTaskRunStatus.Rejected, code: result.code };
    if (result.receipt.storage_epoch !== gate.storage_epoch) return this.block("STALE_STORAGE_EPOCH");
    if (result.status === WriteStatus.AlreadyCommitted && result.commit_id !== request.commit_id) return this.block("INVALID_COMMIT_RECEIPT");
    this.task = publication;
    return { status: LocalTaskRunStatus.Published, task: structuredClone(this.task), receipt: structuredClone(result.receipt) };
  }

  private gate(): StorageGate | null {
    try { return { ...this.options.storage() }; }
    catch { return null; }
  }

  private block(code: string, fault: StorageFault | null = null): LocalTaskRunResult {
    this.frozen = true;
    return { status: LocalTaskRunStatus.Blocked, code, fault };
  }
}
