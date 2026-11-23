import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, Timestamp, Uuid, type DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { CalibrationSchema } from "./simulation.js";
import { VisionBindingSchema } from "./vision-session.js";

export enum VisionResultOutcome { Completed = "completed", OperatorStop = "operator_stop", Error = "error" }

const strict = { additionalProperties: false } as const;
const label = Type.String({ minLength: 1 });
const sample = Type.Object({ observed_at: Timestamp, label_id: label, probability: Type.Number({ minimum: 0, maximum: 1 }) }, strict);
const resultFields = { endpoint_index: NonNegativeInteger, model_id: Uuid, label_id: label, started_at: Timestamp, ended_at: Timestamp,
  target_flow_ml_min: Type.Number({ minimum: 0 }), concentration_mol_l: Type.Union([Type.Null(), Type.Number({ minimum: 0 })]),
  samples: Type.Array(sample, { maxItems: 256 }) };
const result = Type.Union([
  Type.Object({ ...resultFields, outcome: Type.Literal(VisionResultOutcome.Completed), error_message: Type.Null() }, strict),
  Type.Object({ ...resultFields, outcome: Type.Literal(VisionResultOutcome.OperatorStop), error_message: Type.Null() }, strict),
  Type.Object({ ...resultFields, outcome: Type.Literal(VisionResultOutcome.Error), error_message: Type.String({ pattern: "\\S", maxLength: 4096 }) }, strict),
]);
export const VisionReportScopeSchema = Type.Pick(VisionBindingSchema, ["binding_id", "vision_session_id", "plan_revision", "vision_project_id", "vision_project_version", "project_hash"]);
export const VisionResultReportSchema = Type.Object({ ...VisionReportScopeSchema.properties, progress_seq: NonNegativeInteger, result }, strict);
export type VisionResultReport = DeepReadonly<Static<typeof VisionResultReportSchema>>;

const metering = Type.Object({ ...Type.Pick(CalibrationSchema, ["calibration_id", "version", "reference_nl", "reference_steps"]).properties,
  cumulative_steps: NonNegativeDecimalInteger, endpoint_steps: NonNegativeDecimalInteger }, strict);
export const VisionResultPayloadSchema = Type.Object({ binding: VisionBindingSchema, progress_seq: NonNegativeInteger, result, metering }, strict);
export type VisionResultPayload = DeepReadonly<Static<typeof VisionResultPayloadSchema>>;
const correlation = Type.Object({ task_id: Uuid, action_id: Uuid, vision_session_id: Uuid, request_id: Uuid }, strict);
const envelope = createJournalRecordSchema(JournalEventType.VisionResultCommitted, VisionResultPayloadSchema);
export const VisionResultRecordSchema = Type.Object({ ...envelope.properties, correlation }, strict);
export const SavedVisionResultSchema = Type.Object({ request_id: Uuid, event_id: Uuid, recorded_at: Timestamp, ...VisionResultPayloadSchema.properties }, strict);
export type SavedVisionResult = DeepReadonly<Static<typeof SavedVisionResultSchema>>;

const publicResult = Type.Object({ ...resultFields, outcome: Type.Enum(VisionResultOutcome) }, strict);
const publicBinding = Type.Pick(VisionBindingSchema, ["task_id", "action_id", "plan_revision", "vision_project_id", "vision_project_version", "project_hash"]);
const item = Type.Object({ ...publicBinding.properties, event_id: Uuid, recorded_at: Timestamp, progress_seq: NonNegativeInteger, result: publicResult, metering }, strict);
export const VisionResultsPageSchema = Type.Object({ pruned: Type.Optional(Type.Literal(true)), items: Type.Array(item),
  next_cursor: Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]) }, strict);
export type VisionResultsPage = DeepReadonly<Static<typeof VisionResultsPageSchema>>;

export function matchesResultScope(binding: Static<typeof VisionReportScopeSchema>, report: Static<typeof VisionReportScopeSchema>): boolean {
  return binding.binding_id === report.binding_id && binding.vision_session_id === report.vision_session_id && binding.plan_revision === report.plan_revision
    && binding.vision_project_id === report.vision_project_id && binding.vision_project_version === report.vision_project_version && binding.project_hash === report.project_hash;
}
