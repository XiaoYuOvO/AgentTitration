import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import { TaskCommitOperation } from "./task-commit.js";
import { TaskStatusSchema } from "./task-state.js";

export const WaitTaskControlOperationSchema = Type.Union([Type.Literal(TaskCommitOperation.Pause), Type.Literal(TaskCommitOperation.Resume), Type.Literal(TaskCommitOperation.Cancel)]);
export type WaitTaskControlOperation = Static<typeof WaitTaskControlOperationSchema>;
export const WaitTaskControlHttpSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, expected_task_version: PositiveInteger }, { additionalProperties: false });
export type WaitTaskControlHttp = Static<typeof WaitTaskControlHttpSchema>;
export const WaitTaskControlInputSchema = Type.Object({ task_id: Uuid, expected_task_version: PositiveInteger }, { additionalProperties: false });
export type WaitTaskControlInput = Static<typeof WaitTaskControlInputSchema>;
export const WaitTaskControlViewSchema = Type.Object({ task_id: Uuid, task_version: PositiveInteger, plan_revision: PositiveInteger,
  progress_seq: NonNegativeInteger, status: TaskStatusSchema }, { additionalProperties: false });
export type WaitTaskControlView = Static<typeof WaitTaskControlViewSchema>;
