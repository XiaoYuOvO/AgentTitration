import { createHash } from "node:crypto";
import type { ActionProgress } from "../../../../contracts/src/action-progress.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskBusinessCommitSchema } from "../../../../contracts/src/task-commit.js";
import type { TaskBusinessCommit } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";

const validateCommit = createValidator(TaskBusinessCommitSchema);
export type CommitRejection = Extract<CommitResult, { status: "rejected" }>;
export type CommitSnapshot = Readonly<{ draft: TaskBusinessCommit; content_hash: string }>;
type CommitEntry = { content_hash: string; receipt: DurableReceipt | null };
export type PreparedBusinessCommit = Readonly<{
  status: "ready";
  record_draft: { event_type: TaskBusinessCommit["event_type"]; correlation: TaskBusinessCommit["correlation"]; payload: object };
  publish: (receipt: DurableReceipt) => void;
}>;

function reject(code: CommitRejection["code"], message: string): CommitRejection {
  return { status: "rejected", code, message };
}

export function snapshotBusinessCommit(input: unknown): CommitSnapshot {
  const text = canonicalJson(input);
  const copy: unknown = JSON.parse(text);
  const checked = validateCommit(copy);
  if (!checked.valid) throw new Error("Invalid closed task business commit.");
  return { draft: checked.value, content_hash: createHash("sha256").update(text, "utf8").digest("hex") };
}

function referencesMatch(draft: TaskBusinessCommit): boolean {
  const change = draft.changes[0], entity = change.replacement, task = entity.value;
  if (change.entity_kind !== entity.entity_kind || change.entity_id !== entity.entity_id
    || entity.entity_id !== task.task_id || draft.correlation.task_id !== entity.entity_id
    || task.action_ids.length !== task.plan.move_list.length || task.action_index >= task.action_ids.length) return false;
  const matchesProgress = (progress: ActionProgress): boolean => task.action_ids[progress.action_index] === progress.action_id
    && task.plan.move_list[progress.action_index]?.action === progress.action;
  if (task.progress !== null && (!matchesProgress(task.progress) || task.progress.action_index !== task.action_index)) return false;
  if (task.pause !== null && task.pause.action_id !== task.action_ids[task.action_index]) return false;
  if (task.inflight_unit !== null && (!matchesProgress(task.inflight_unit.next_progress)
    || task.inflight_unit.next_progress.action_index !== task.action_index || task.inflight_unit.plan_revision !== task.plan_revision)) return false;
  if (draft.payload.action_result !== null && !matchesProgress(draft.payload.action_result.progress)) return false;
  const budgets = new Set<string>();
  const calibrations = Object.values(task.snapshot.calibrations);
  for (const budget of task.budgets) {
    if (task.action_ids[budget.action_index] !== budget.action_id || !task.plan.move_list[budget.action_index]
      || budgets.has(budget.action_id) || !calibrations.some((calibration) => calibration.calibration_id === budget.calibration_id
        && calibration.version === budget.calibration_version)) return false;
    budgets.add(budget.action_id);
  }
  return true;
}

export class BusinessCommitState {
  private tasks = new Map<string, SimulationTaskEntity>();
  private commits = new Map<string, CommitEntry>();

  readTask(task_id: string): SimulationTaskEntity | null {
    const task = this.tasks.get(task_id);
    return task ? structuredClone(task) : null;
  }

  prepare(snapshot: CommitSnapshot): PreparedBusinessCommit | CommitRejection | Extract<CommitResult, { status: "already_committed" }> {
    const { draft, content_hash } = snapshot;
    const prior = this.commits.get(draft.commit_id);
    if (prior) {
      if (prior.content_hash !== content_hash) return reject("identity_conflict", "Commit ID already has different content.");
      if (prior.receipt === null) throw new Error("Committed entry lacks a durable receipt.");
      return { status: "already_committed", commit_id: draft.commit_id, receipt: prior.receipt };
    }
    if (!referencesMatch(draft)) return reject("identity_conflict", "Task entity or action references do not match.");
    const change = draft.changes[0], replacement = change.replacement;
    const current = this.tasks.get(change.entity_id);
    if (draft.event_type === "task_accepted") {
      if (current || change.expected_version !== 0 || replacement.version !== 1) return reject("version_conflict", "Task already exists.");
    } else if (!current || current.version !== change.expected_version || current.version === Number.MAX_SAFE_INTEGER
      || replacement.version !== current.version + 1) {
      return reject("version_conflict", "Task storage version does not match.");
    }
    const tasks = new Map(this.tasks), commits = new Map(this.commits);
    tasks.set(change.entity_id, structuredClone(replacement));
    const entry: CommitEntry = { content_hash, receipt: null };
    commits.set(draft.commit_id, entry);
    const { event_type, correlation, payload, commit_id, input_event_ids, settlement_keys, changes } = draft;
    return {
      status: "ready",
      record_draft: { event_type, correlation, payload: { ...payload, commit_id, input_event_ids, settlement_keys, changes } },
      publish: (receipt) => {
        entry.receipt = receipt;
        this.tasks = tasks;
        this.commits = commits;
      },
    };
  }
}
