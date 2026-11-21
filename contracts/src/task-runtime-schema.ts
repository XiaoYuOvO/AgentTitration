import type { TaskCommitOperation } from "./task-commit.js";

export type LocalTaskOperation =
  | Readonly<{ kind: TaskCommitOperation.Advance; node_id: string }>
  | Readonly<{ kind: TaskCommitOperation.Pause; expected_task_version: number; pause_id: string }>
  | Readonly<{ kind: TaskCommitOperation.Resume; expected_task_version: number }>
  | Readonly<{ kind: TaskCommitOperation.Cancel; expected_task_version: number }>;
