import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import { TaskCommitOperation } from "./task-commit.js";
import { SimulationTaskEntitySchema, SimulationTaskSchema } from "./simulation-task.js";

export const LocalTaskOperationSchema = Type.Union([
  Type.Object({ kind: Type.Literal(TaskCommitOperation.Advance), node_id: Uuid }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskCommitOperation.Pause), expected_task_version: PositiveInteger, pause_id: Uuid }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskCommitOperation.Resume), expected_task_version: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(TaskCommitOperation.Cancel), expected_task_version: PositiveInteger }, { additionalProperties: false }),
]);
export type LocalTaskOperation = Readonly<Static<typeof LocalTaskOperationSchema>>;

export const TaskRuntimeEntitySchema = Type.Object({
  ...SimulationTaskEntitySchema.properties,
  value: Type.Object({
    ...Type.Omit(SimulationTaskSchema, ["plan", "snapshot", "action_ids"]).properties,
    plan: Type.Unknown(), snapshot: Type.Unknown(), action_ids: Type.Unknown(),
  }, { additionalProperties: false }),
}, { additionalProperties: false });
