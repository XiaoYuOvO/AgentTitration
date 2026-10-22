import type { ActionResult } from "../../../../contracts/src/action-decision.js";
import type { BusinessCommitDraft, Correlation, DurableReceipt, StorageFault } from "../../../../contracts/src/journal.js";
import { SimulationTaskEntitySchema } from "../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { BusinessCommitPort } from "../../ports/storage.js";
import type { ActionContext } from "../actions/action-command.js";
import type { ActionRegistry } from "../actions/action-registry.js";
import { LocalTaskTransitionError, transitionLocalTask } from "./local-task-transition.js";
import type { LocalTaskOperation } from "./local-task-transition.js";

export type LocalTaskPayload = Readonly<{
  operation: LocalTaskOperation["kind"]; phase: "progress" | null; action_result: ActionResult | null;
}>;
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
  | Readonly<{ status: "published"; task: SimulationTaskEntity; receipt: DurableReceipt }>
  | Readonly<{ status: "unchanged"; task: SimulationTaskEntity }>
  | Readonly<{ status: "rejected"; code: string }>
  | Readonly<{ status: "blocked"; code: string; fault: StorageFault | null }>;
const validateTask = createValidator(SimulationTaskEntitySchema);

export class LocalTaskRunner {
  private readonly options: LocalTaskRunnerOptions;
  private readonly limit: number;
  private task: SimulationTaskEntity;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private frozen = false;

  constructor(options: LocalTaskRunnerOptions) {
    this.options = { ...options };
    this.limit = options.max_pending ?? 128;
    if (!Number.isSafeInteger(this.limit) || this.limit < 1 || !validateTask(options.initial_task).valid) {
      throw new Error("Invalid local task runner configuration.");
    }
    this.task = structuredClone(options.initial_task);
  }

  status(): Readonly<{ task: SimulationTaskEntity; pending: number; frozen: boolean }> {
    return { task: structuredClone(this.task), pending: this.pending, frozen: this.frozen };
  }

  execute(request: LocalTaskRequest): Promise<LocalTaskRunResult> {
    if (this.frozen) return Promise.resolve(this.block("STORAGE_UNAVAILABLE"));
    if (this.pending >= this.limit) return Promise.resolve({ status: "rejected", code: "QUEUE_FULL" });
    let snapshot: LocalTaskRequest;
    try { snapshot = structuredClone(request); }
    catch { return Promise.resolve({ status: "rejected", code: "INVALID_REQUEST" }); }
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
      candidate = transitionLocalTask({ ...this.options.context(current), task: current }, request.operation, this.options.registry);
    } catch (error) {
      return { status: "rejected", code: error instanceof LocalTaskTransitionError ? error.code : "INVALID_TRANSITION" };
    }
    if (candidate === null) return { status: "unchanged", task: structuredClone(this.task) };
    const publication = structuredClone(candidate.task);
    const draft: BusinessCommitDraft<SimulationTaskEntity, LocalTaskPayload> = {
      event_type: candidate.event_type, correlation: request.correlation, commit_id: request.commit_id,
      input_event_ids: [], settlement_keys: [],
      changes: [{ entity_kind: "task", entity_id: this.task.entity_id, expected_version: this.task.version, replacement: candidate.task }],
      payload: { operation: request.operation.kind, phase: candidate.event_type === "effect_committed" ? "progress" : null,
        action_result: candidate.action_result },
    };
    let result;
    try { result = await this.options.commits.commit(draft); }
    catch { return this.block("COMMIT_OUTCOME_UNKNOWN"); }
    if (result.status === "storage_fault") return this.block("STORAGE_FAULT", result);
    const after = this.gate();
    if (!after?.writable || after.storage_epoch !== gate.storage_epoch) return this.block("STALE_STORAGE_EPOCH");
    if (result.status === "rejected") return { status: "rejected", code: result.code };
    if (result.receipt.storage_epoch !== gate.storage_epoch) return this.block("STALE_STORAGE_EPOCH");
    if (result.status === "already_committed" && result.commit_id !== request.commit_id) return this.block("INVALID_COMMIT_RECEIPT");
    this.task = publication;
    return { status: "published", task: structuredClone(this.task), receipt: structuredClone(result.receipt) };
  }

  private gate(): StorageGate | null {
    try { return { ...this.options.storage() }; }
    catch { return null; }
  }

  private block(code: string, fault: StorageFault | null = null): LocalTaskRunResult {
    this.frozen = true;
    return { status: "blocked", code, fault };
  }
}
