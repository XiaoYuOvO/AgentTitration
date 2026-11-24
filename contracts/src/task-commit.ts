import type { TUnion } from "@sinclair/typebox";
import { EntityKind } from "./common.js";
import { TaskStatus } from "./task-state.js";
import { JournalEventType } from "./journal-schema.js";
export enum TaskCommitOperation {
  Accept = "accept",
  Advance = "advance",
  Pause = "pause",
  Resume = "resume",
  Cancel = "cancel",
  Lock = "lock",
}
export enum TaskCommitPhase {
  Progress = "progress",
}
import { Type } from "@sinclair/typebox";
import type { Static, TObject, TProperties } from "@sinclair/typebox";
import { ActionResultSchema } from "./action-decision.js";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema } from "./journal-schema.js";
import { PlanSchema } from "./plan.js";
import { SimulationTaskEntitySchema, SimulationTaskSchema, TaskBudgetSchema } from "./simulation-task.js";

export const TaskCommitCorrelationSchema = Type.Object({
  ...CorrelationSchema.properties, task_id: Uuid, operation_id: Uuid,
}, { additionalProperties: false });
export const TaskEntityChangeSchema = Type.Object({
  entity_kind: Type.Literal(EntityKind.Task), entity_id: Uuid, expected_version: NonNegativeInteger,
  replacement: SimulationTaskEntitySchema,
}, { additionalProperties: false });
const acceptedValue = Type.Object({
  ...SimulationTaskSchema.properties, status: Type.Literal(TaskStatus.Accepted),
  task_version: Type.Literal(1), plan_revision: Type.Literal(1), progress_seq: Type.Literal(0), action_index: Type.Literal(0),
  progress: Type.Null(), pause: Type.Null(), inflight_unit: Type.Null(), started_at: Type.Null(), finished_at: Type.Null(),
  cancel_intent: Type.Literal(false),
  budgets: Type.Array(Type.Object({ ...TaskBudgetSchema.properties,
    used_steps: Type.Literal("0"), reserved_steps: Type.Literal("0"),
  }, { additionalProperties: false }), { uniqueItems: true }),
}, { additionalProperties: false });
const acceptedChange = Type.Object({
  ...TaskEntityChangeSchema.properties, expected_version: Type.Literal(0),
  replacement: Type.Object({ ...SimulationTaskEntitySchema.properties,
    version: Type.Literal(1), value: acceptedValue,
  }, { additionalProperties: false }),
}, { additionalProperties: false });
const updatedChange = Type.Object({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }, { additionalProperties: false });
const result = Type.Union([ActionResultSchema, Type.Null()]);
export const TaskAcceptedPayloadSchema = Type.Object({
  operation: Type.Literal(TaskCommitOperation.Accept), phase: Type.Null(), action_result: Type.Null(), submitted_plan: PlanSchema,
}, { additionalProperties: false });
export const LocalTaskControlPayloadSchema = Type.Object({
  operation: Type.Union(([TaskCommitOperation.Advance, TaskCommitOperation.Pause, TaskCommitOperation.Resume, TaskCommitOperation.Cancel] as const).map((value) => Type.Literal(value))),
  phase: Type.Null(), action_result: result,
}, { additionalProperties: false });
export const LocalTaskProgressPayloadSchema = Type.Object({
  operation: Type.Literal(TaskCommitOperation.Advance), phase: Type.Literal(TaskCommitPhase.Progress), action_result: result,
}, { additionalProperties: false });
export const LocalTaskPayloadSchema = Type.Union([LocalTaskControlPayloadSchema, LocalTaskProgressPayloadSchema]);

type TaskCommitEvent = JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted;
const reserved = ["commit_id", "input_event_ids", "settlement_keys", "changes"];
export function createTaskCommitSchemas<const E extends TaskCommitEvent, P extends TProperties, C extends TObject>(event_type: E, payload: TObject<P>, change: C, inputCount = 0) {
  if (payload.additionalProperties !== false || change.additionalProperties !== false
    || reserved.some((key) => Object.hasOwn(payload.properties, key))) {
    throw new Error("Task commit schemas require closed objects without reserved payload fields.");
  }
  const fields = {
    commit_id: Uuid, input_event_ids: Type.Array(Uuid, { minItems: inputCount, maxItems: inputCount, uniqueItems: true }),
    settlement_keys: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { maxItems: 0, uniqueItems: true }),
    changes: Type.Tuple([change]),
  };
  const draft = Type.Object({ event_type: Type.Literal(event_type), correlation: TaskCommitCorrelationSchema,
    ...fields, payload,
  }, { additionalProperties: false });
  const envelope = createJournalRecordSchema(event_type, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
  const record = Type.Object({ ...envelope.properties, correlation: TaskCommitCorrelationSchema }, { additionalProperties: false });
  return { draft, record };
}
const accepted = createTaskCommitSchemas(JournalEventType.TaskAccepted, TaskAcceptedPayloadSchema, acceptedChange);
const control = createTaskCommitSchemas(JournalEventType.TaskControlCommitted, LocalTaskControlPayloadSchema, updatedChange);
const progress = createTaskCommitSchemas(JournalEventType.EffectCommitted, LocalTaskProgressPayloadSchema, updatedChange);
const faultLock = createTaskCommitSchemas(JournalEventType.TaskControlCommitted, Type.Object({
  operation: Type.Literal(TaskCommitOperation.Lock), phase: Type.Null(), action_result: Type.Null(),
}, { additionalProperties: false }), updatedChange, 1);
export const TaskAcceptedDraftSchema = accepted.draft;
export const TaskAcceptedRecordSchema = accepted.record;
export const LocalTaskControlDraftSchema = Type.Union([control.draft, faultLock.draft]);
export const LocalTaskControlRecordSchema = Type.Union([control.record, faultLock.record]);
export type TaskFaultLockDraft = DeepReadonly<Static<typeof faultLock.draft>>;
export const LocalTaskProgressDraftSchema = progress.draft;
export const LocalTaskProgressRecordSchema = progress.record;
export const TaskBusinessDraftSchema: TUnion<[typeof TaskAcceptedDraftSchema, typeof LocalTaskControlDraftSchema, typeof LocalTaskProgressDraftSchema]> = Type.Union([TaskAcceptedDraftSchema, LocalTaskControlDraftSchema, LocalTaskProgressDraftSchema]);
export const TaskBusinessRecordSchema: TUnion<[typeof TaskAcceptedRecordSchema, typeof LocalTaskControlRecordSchema, typeof LocalTaskProgressRecordSchema]> = Type.Union([TaskAcceptedRecordSchema, LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema]);
export type LocalTaskPayload = DeepReadonly<Static<typeof LocalTaskPayloadSchema>>;
export type TaskAcceptedPayload = DeepReadonly<Static<typeof TaskAcceptedPayloadSchema>>;
export type TaskBusinessPayload = LocalTaskPayload | TaskAcceptedPayload | TaskFaultLockDraft["payload"];
export type TaskBusinessDraft = DeepReadonly<Static<typeof TaskBusinessDraftSchema>>;
export type TaskBusinessRecord = DeepReadonly<Static<typeof TaskBusinessRecordSchema>>;
