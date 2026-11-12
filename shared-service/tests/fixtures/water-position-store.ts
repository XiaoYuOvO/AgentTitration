import { EntityKind } from "../../../contracts/src/common.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskCommitOperation, TaskCommitPhase } from "../../../contracts/src/task-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import type { SimulationBusinessPort } from "../../src/ports/storage.js";
import { fixtureId } from "./action-context.js";

type Draft = Parameters<SimulationBusinessPort["commit"]>[0];
export async function seedWaterPosition(store: SimulationBusinessPort, input: ActionContext, device_only = false, accepted_only = false): Promise<ActionContext> {
  const save = async (draft: Draft) => { const result = await store.commit(draft); if (result.status !== WriteStatus.Durable) throw new Error("Water fixture commit failed."); };
  await save({ event_type: JournalEventType.SimulationInitialized, commit_id: fixtureId(1201), correlation: { operation_id: fixtureId(1202) },
    input_event_ids: [], settlement_keys: [], payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: fixtureId(205), snapshot: input.task.value.snapshot },
    changes: [{ entity_kind: EntityKind.Device, entity_id: input.device.entity_id, expected_version: 0, replacement: input.device },
      ...input.inventories.map(replacement => ({ entity_kind: EntityKind.Inventory as const, entity_id: replacement.entity_id, expected_version: 0, replacement }))] });
  if (device_only) return input;
  const accepted = { ...input.task, value: { ...input.task.value, status: TaskStatus.Accepted, started_at: null, progress: null,
    budgets: input.task.value.budgets.map(budget => ({ ...budget, used_steps: "0", reserved_steps: "0" })) } };
  await save({ event_type: JournalEventType.TaskAccepted, commit_id: fixtureId(1203), correlation: { operation_id: fixtureId(1204), task_id: input.task.entity_id },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: input.task.entity_id, expected_version: 0, replacement: accepted }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: input.task.value.plan } });
  if (accepted_only) return { ...input, task: accepted };
  const task = { ...input.task, version: 2, value: { ...input.task.value, task_version: 2, progress_seq: 1 } };
  await save({ event_type: JournalEventType.EffectCommitted, commit_id: fixtureId(1205), correlation: { operation_id: fixtureId(1206), task_id: task.entity_id },
    input_event_ids: [], settlement_keys: [], changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: 1, replacement: task }],
    payload: { operation: TaskCommitOperation.Advance, phase: TaskCommitPhase.Progress, action_result: null } });
  return { ...input, task };
}
