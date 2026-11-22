import { TransferDirection, TransferLocationKind, type TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

function check(condition: boolean): asserts condition { if (!condition) throw new TransferPositionError(); }

export type StateCheck = (condition: boolean) => asserts condition;

export function runningAction(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const value = task.value;
  requireState(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  return definition.plan.move_list[value.action_index];
}

export function startedAction(task: SimulationTaskEntity, definition: ValidatedTaskDefinition, requireState: StateCheck) {
  const action = runningAction(task, definition, requireState);
  requireState(task.value.started_at !== null && task.value.finished_at === null);
  return action;
}

export function matchesCurrentAction(task: SimulationTaskEntity, progress: { readonly action_id: string; readonly action_index: number }): boolean {
  const { action_ids, action_index } = task.value;
  return progress.action_index === action_index && progress.action_id === action_ids[action_index];
}

export function sourceTransfer(transfer: TransferProgress | null): TransferProgress {
  check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Aspirate);
  check(transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === transfer.source_id);
  return transfer;
}

export function targetTransfer(transfer: TransferProgress | null, tube: number): TransferProgress {
  check(transfer !== null && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Dispense);
  check(transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === tube);
  return transfer;
}
