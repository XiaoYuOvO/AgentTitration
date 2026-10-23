import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Purpose, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { PlanSchema } from "./plan.js";
import { PlanAnalysisSchema } from "./plan-analysis.js";
import { ApiErrorSchema, JsonValueSchema, RuntimeIdentitySchema } from "./runtime.js";
import type { ApiError, RequestRecord } from "./runtime.js";
import { SimulationTaskSchema } from "./simulation-task.js";

export const TaskSubmitInputSchema = Type.Object({ ...PlanSchema.properties,
  mock: Type.Optional(Type.Boolean()), confirm: Type.Literal(true) }, { additionalProperties: false });
export const PlanPreviewInputSchema = PlanSchema;
export const TaskGetInputSchema = Type.Object({ task_id: Uuid }, { additionalProperties: false });
export const RequestGetInputSchema = Type.Object({ purpose: Purpose, request_id: Uuid }, { additionalProperties: false });
export const TaskAcceptedViewSchema = Type.Object({ task_id: Uuid, mock: Type.Literal(true), status: Type.Literal("accepted"),
  task_version: Type.Literal(1), plan_revision: Type.Literal(1), progress_seq: Type.Literal(0), created_at: Timestamp },
{ additionalProperties: false });
export const TaskViewSchema = Type.Object({
  ...Type.Pick(SimulationTaskSchema, ["schema_version", "task_id", "mock", "status", "task_version", "plan_revision", "progress_seq",
    "action_index", "progress", "pause", "budgets", "inflight_unit", "created_at", "updated_at", "started_at", "finished_at"]).properties,
  allowed_operations: Type.Tuple([]), execution_blocked: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
}, { additionalProperties: false });
export const RequestRecordSchema = Type.Object({ purpose: Purpose, request_id: Uuid, service_instance_id: Uuid,
  operation: Type.String({ minLength: 1, maxLength: 256 }), request_registered: Type.Literal(true),
  status: Type.Union((["accepted", "running", "succeeded", "failed", "unknown"] as const).map((value) => Type.Literal(value))),
  task_id: Type.Union([Uuid, Type.Null()]), result: Type.Ref(JsonValueSchema), error: Type.Union([ApiErrorSchema, Type.Null()]),
}, { additionalProperties: false });
export const ServiceSnapshotSchema = Type.Object({ schema_version: SchemaVersion, runtime_identity: RuntimeIdentitySchema,
  startup_status: Type.Union([Type.Literal("ready"), Type.Literal("read_only")]),
  storage_status: Type.Union([Type.Literal("verified"), Type.Literal("read_only")]), storage_epoch: PositiveInteger,
  device_ready: Type.Boolean(), device_mode: Type.Literal("simulated"), hardware_verified: Type.Literal(false),
  capabilities: Type.Object({ plan_preview: Type.Boolean(), task_submit: Type.Boolean(), task_read: Type.Boolean(), request_read: Type.Boolean(),
    supported_plans: Type.Tuple([Type.Literal("all_wait"), Type.Literal("single_uv")]) }, { additionalProperties: false }),
}, { additionalProperties: false });
export const PlanPreviewViewSchema = PlanAnalysisSchema;
export type TaskSubmitInput = DeepReadonly<Static<typeof TaskSubmitInputSchema>>;
export type PlanPreviewInput = DeepReadonly<Static<typeof PlanPreviewInputSchema>>;
export type TaskGetInput = DeepReadonly<Static<typeof TaskGetInputSchema>>;
export type RequestGetInput = DeepReadonly<Static<typeof RequestGetInputSchema>>;
export type TaskAcceptedView = DeepReadonly<Static<typeof TaskAcceptedViewSchema>>;
export type TaskView = DeepReadonly<Static<typeof TaskViewSchema>>;
export type ServiceSnapshot = DeepReadonly<Static<typeof ServiceSnapshotSchema>>;
export type PlanPreviewView = DeepReadonly<Static<typeof PlanPreviewViewSchema>>;
export type QueryResult<T> = Readonly<{ status: "ok"; data: T }> | Readonly<{ status: "rejected"; error: ApiError }>;
export type OperationMap = {
  "task.submit": { input: TaskSubmitInput; output: TaskAcceptedView };
  "plan.preview": { input: PlanPreviewInput; output: PlanPreviewView };
  "task.get": { input: TaskGetInput; output: TaskView };
  "request.get": { input: RequestGetInput; output: RequestRecord };
};
export type SubmitOperation = "task.submit";
export type QueryOperation = Exclude<keyof OperationMap, SubmitOperation>;
export type OperationInput<K extends keyof OperationMap> = OperationMap[K]["input"];
export type OperationOutput<K extends keyof OperationMap> = OperationMap[K]["output"];
