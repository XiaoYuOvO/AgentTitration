import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { TitrationBudgetRevisionInputSchema } from "./titration-budget-revision.js";
import { TitrationResumeInputSchema } from "./vision-window-commit.js";
import { DropwiseResidueDispositionSchema, TitrationResidueDispositionSchema } from "./titration-residue.js";
import { TaskControlHttpSchema } from "./task-control.js";

export enum TitrationManagementOperation { ReviseBudget = "budget_revisions", Resume = "resume" }
export const TitrationBudgetManagementInputSchema = Type.Object({ ...TitrationBudgetRevisionInputSchema.properties,
  resume_after_revision: Type.Optional(Type.Boolean({ default: false })) }, { additionalProperties: false });
const { task_id: _revisionTask, ...revision } = TitrationBudgetManagementInputSchema.properties;
export const TitrationBudgetManagementHttpSchema = Type.Object({ ...revision, service_instance_id: Uuid, request_id: Uuid }, { additionalProperties: false });
export const TitrationManagementResumeInputSchema = Type.Object({ ...TitrationResumeInputSchema.properties,
  residue_disposition: Type.Optional(TitrationResidueDispositionSchema) }, { additionalProperties: false });
const { task_id: _resumeTask, ...resume } = TitrationManagementResumeInputSchema.properties;
export const TitrationResumeHttpSchema = Type.Object({ ...resume, service_instance_id: Uuid, request_id: Uuid }, { additionalProperties: false });
export const DropwiseResumeInputSchema = Type.Object({ ...TitrationResumeInputSchema.properties, residue_disposition: DropwiseResidueDispositionSchema }, { additionalProperties: false });
export const ManagementResumeInputSchema = Type.Union([TitrationManagementResumeInputSchema, DropwiseResumeInputSchema]);
const dropwiseResumeHttp = Type.Object({ ...TitrationResumeHttpSchema.properties, residue_disposition: DropwiseResidueDispositionSchema }, { additionalProperties: false });
export const TaskResumeHttpSchema = Type.Union([TaskControlHttpSchema, TitrationResumeHttpSchema, dropwiseResumeHttp]);
export type DropwiseResumeInput = Static<typeof DropwiseResumeInputSchema>;
export type ManagementResumeInput = Static<typeof ManagementResumeInputSchema>;
export function isDropwiseResume(input: ManagementResumeInput): input is DropwiseResumeInput {
  return input.residue_disposition !== undefined && "action_id" in input.residue_disposition;
}
export type TitrationBudgetManagementInput = Static<typeof TitrationBudgetManagementInputSchema>;
export type TitrationBudgetManagementHttp = Static<typeof TitrationBudgetManagementHttpSchema>;
export type TitrationResumeInput = Static<typeof TitrationManagementResumeInputSchema>;
export type TaskResumeHttp = Static<typeof TaskResumeHttpSchema>;
