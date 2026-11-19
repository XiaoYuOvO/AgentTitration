import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { TitrationBudgetRevisionInputSchema } from "./titration-budget-revision.js";
import { TitrationResumeInputSchema } from "./vision-window-commit.js";
import { WaitTaskControlHttpSchema } from "./wait-task-control.js";

export enum TitrationManagementOperation { ReviseBudget = "budget_revisions", Resume = "resume" }
export const TitrationBudgetManagementInputSchema = Type.Object({ ...TitrationBudgetRevisionInputSchema.properties,
  resume_after_revision: Type.Optional(Type.Boolean({ default: false })) }, { additionalProperties: false });
const { task_id: _revisionTask, ...revision } = TitrationBudgetManagementInputSchema.properties;
export const TitrationBudgetManagementHttpSchema = Type.Object({ ...revision, service_instance_id: Uuid, request_id: Uuid }, { additionalProperties: false });
const { task_id: _resumeTask, ...resume } = TitrationResumeInputSchema.properties;
export const TitrationResumeHttpSchema = Type.Object({ ...resume, service_instance_id: Uuid, request_id: Uuid }, { additionalProperties: false });
export const TaskResumeHttpSchema = Type.Union([WaitTaskControlHttpSchema, TitrationResumeHttpSchema]);
export type TitrationBudgetManagementInput = Static<typeof TitrationBudgetManagementInputSchema>;
export type TitrationBudgetManagementHttp = Static<typeof TitrationBudgetManagementHttpSchema>;
export type TitrationResumeInput = Static<typeof TitrationResumeInputSchema>;
export type TaskResumeHttp = Static<typeof TaskResumeHttpSchema>;
