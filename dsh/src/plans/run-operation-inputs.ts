import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid } from "../../../contracts/src/common.js";
import { ReconciliationSubmitHttpSchema } from "../../../contracts/src/reconciliation-submit.js";
import { ReconciliationListInputSchema } from "../../../contracts/src/reconciliation-query.js";
import { TaskResumeHttpSchema, TitrationBudgetManagementHttpSchema } from "../../../contracts/src/titration-management.js";
import { TaskControlHttpSchema } from "../../../contracts/src/task-control.js";
import { TaskAllowedOperation } from "../../../contracts/src/task-state.js";
import { PlanSummarySchema } from "./inputs.js";
import { PageInputSchema } from "../../../contracts/src/layout-query.js";

export enum RunQueryKind { Runs = "runs", Task = "task", Devices = "devices", CalibrationDisposition = "calibration_disposition", Cases = "cases", Case = "case", Receipt = "receipt", Storage = "storage", PlanningLayout = "planning_layout" }
const closed = { additionalProperties: false };
export const RunOperationQuerySchema = Type.Union([
  Type.Object({ kind: Type.Literal(RunQueryKind.Storage) }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.PlanningLayout), ...PageInputSchema.properties }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Receipt), purpose: Type.Union([Type.Literal(ClientPurpose.Management), Type.Literal(ClientPurpose.Mcp)]), request_id: Uuid }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Runs), name: PlanSummarySchema.properties.name, revision: PositiveInteger }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Task), task_id: Uuid }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Devices) }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.CalibrationDisposition) }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Cases), cursor: ReconciliationListInputSchema.properties.cursor }, closed),
  Type.Object({ kind: Type.Literal(RunQueryKind.Case), reconciliation_id: Uuid }, closed),
]);
export const RunOperationSubmitSchema = Type.Union([
  Type.Object({ operation: Type.Literal(TaskAllowedOperation.Pause), task_id: Uuid, body: TaskControlHttpSchema }, closed),
  Type.Object({ operation: Type.Literal(TaskAllowedOperation.Cancel), task_id: Uuid, body: TaskControlHttpSchema }, closed),
  Type.Object({ operation: Type.Literal(TaskAllowedOperation.Resume), task_id: Uuid, body: TaskResumeHttpSchema }, closed),
  Type.Object({ operation: Type.Literal(TaskAllowedOperation.ReviseBudget), task_id: Uuid, body: TitrationBudgetManagementHttpSchema }, closed),
  Type.Object({ operation: Type.Literal(TaskAllowedOperation.Reconcile), reconciliation_id: Uuid, body: ReconciliationSubmitHttpSchema }, closed),
]);
export const RunRowsSchema = Type.Array(Type.Object({ run_number: PositiveInteger, request_id: Uuid, instance: Uuid,
  task_id: Type.Union([Uuid, Type.Null()]), mock: Type.Boolean() }, closed));
export type RunRead = Static<typeof RunOperationQuerySchema>;
export type RunWrite = Static<typeof RunOperationSubmitSchema>;
