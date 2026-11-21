import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import { TaskCommitOperation } from "./task-commit.js";
import { TaskStatusSchema } from "./task-state.js";

export const TaskControlOperationSchema = Type.Union([Type.Literal(TaskCommitOperation.Pause), Type.Literal(TaskCommitOperation.Resume), Type.Literal(TaskCommitOperation.Cancel)]);
export type TaskControlOperation = Static<typeof TaskControlOperationSchema>;
export const TaskControlHttpSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, expected_task_version: PositiveInteger }, { additionalProperties: false });
export type TaskControlHttp = Static<typeof TaskControlHttpSchema>;
export const TaskControlInputSchema = Type.Object({ task_id: Uuid, expected_task_version: PositiveInteger }, { additionalProperties: false });
export type TaskControlInput = Static<typeof TaskControlInputSchema>;
export const TaskControlViewSchema = Type.Object({ task_id: Uuid, task_version: PositiveInteger, plan_revision: PositiveInteger,
  progress_seq: NonNegativeInteger, status: TaskStatusSchema }, { additionalProperties: false });
export type TaskControlView = Static<typeof TaskControlViewSchema>;
