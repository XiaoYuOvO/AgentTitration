export enum ActionDecisionKind {
  Wait = "wait",
  Done = "done",
  Pause = "pause",
}
import { Type, type Static } from "@sinclair/typebox";
import { CompletedActionProgressSchema, type ActionProgress } from "./action-progress.js";
import { SchemaVersion, Timestamp, Uuid, type DeepReadonly } from "./common.js";
import type { DeviceUnit, ParallelUnit } from "./execution-unit.js";
import type { TaskPause } from "./task-state.js";

export const ActionResultSchema = Type.Object({
  schema_version: SchemaVersion, completed_at: Timestamp, progress: CompletedActionProgressSchema,
  evidence_ids: Type.Array(Uuid, { uniqueItems: true }),
}, { additionalProperties: false });
export type ActionResult = DeepReadonly<Static<typeof ActionResultSchema>>;
export type WaitDecision = Readonly<{ schema_version: 1; kind: ActionDecisionKind.Wait; deadline_at: string; next_progress: ActionProgress }>;
export type DoneDecision = Readonly<{ schema_version: 1; kind: ActionDecisionKind.Done; result: ActionResult }>;
export type PauseDecision = Readonly<{ schema_version: 1; kind: ActionDecisionKind.Pause; pause: TaskPause; next_progress: ActionProgress }>;
export type NonVisualDecision = DeviceUnit | ParallelUnit | WaitDecision | DoneDecision | PauseDecision;

export function decisionProgress(decision: NonVisualDecision): ActionProgress {
  return decision.kind === ActionDecisionKind.Done ? decision.result.progress : decision.next_progress;
}
