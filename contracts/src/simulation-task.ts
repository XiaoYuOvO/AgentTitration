import { EntityKind } from "./common.js";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { ActionProgressSchema } from "./action-progress.js";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ExecutionUnitSchema } from "./execution-unit.js";
import { ActionSchema, PlanSchema, TitrationActionSchema } from "./plan.js";
import { SimulationSnapshotSchema } from "./simulation-snapshot.js";
import { TaskPauseSchema, TaskStatusSchema } from "./task-state.js";
import { TaskAcceptanceResourcesSchema } from "./task-acceptance-resources.js";

export const FixedPlanSchema = Type.Object({
  ...Type.Required(PlanSchema).properties,
  move_list: Type.Array(Type.Union([...ActionSchema.anyOf.map((action) => Type.Required(action)),
    Type.Required(Type.Omit(TitrationActionSchema, ["residue_policy"]))]), { minItems: 1 }),
}, { additionalProperties: false });
export const TaskBudgetSchema = Type.Object({
  action_id: Uuid, action_index: NonNegativeInteger, budget_nl: PositiveDecimalInteger,
  used_steps: NonNegativeDecimalInteger, reserved_steps: NonNegativeDecimalInteger,
  calibration_id: Uuid, calibration_version: PositiveInteger,
}, { additionalProperties: false });
const nullableTime = Type.Union([Timestamp, Type.Null()]);
export const SimulationTaskSchema = Type.Object({
  schema_version: SchemaVersion, task_id: Uuid, mock: Type.Boolean(), status: TaskStatusSchema,
  task_version: PositiveInteger, plan_revision: PositiveInteger, progress_seq: NonNegativeInteger,
  plan: FixedPlanSchema, snapshot: SimulationSnapshotSchema,
  acceptance_resources: Type.Optional(TaskAcceptanceResourcesSchema),
  action_ids: Type.Array(Uuid, { minItems: 1, uniqueItems: true }), action_index: NonNegativeInteger,
  progress: Type.Union([ActionProgressSchema, Type.Null()]),
  pause: Type.Union([TaskPauseSchema, Type.Null()]),
  inflight_unit: Type.Union([ExecutionUnitSchema, Type.Null()]),
  budgets: Type.Array(TaskBudgetSchema, { uniqueItems: true }),
  created_at: Timestamp, updated_at: Timestamp, started_at: nullableTime, finished_at: nullableTime,
  cancel_intent: Type.Boolean(),
}, { additionalProperties: false });
export const SimulationTaskEntitySchema = Type.Object({
  entity_kind: Type.Literal(EntityKind.Task), entity_id: Uuid, version: PositiveInteger, value: SimulationTaskSchema,
}, { additionalProperties: false });
export type FixedPlan = DeepReadonly<Static<typeof FixedPlanSchema>>;
export type TaskBudget = DeepReadonly<Static<typeof TaskBudgetSchema>>;
export type SimulationTask = DeepReadonly<Static<typeof SimulationTaskSchema>>;
export type SimulationTaskEntity = DeepReadonly<Static<typeof SimulationTaskEntitySchema>>;
