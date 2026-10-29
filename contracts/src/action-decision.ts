export enum ActionDecisionKind {
  Wait = "wait",
  Done = "done",
  Pause = "pause",
}
export enum ActionDecisionValidationCode {
  ProgressMismatch = "progress_mismatch",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { createValidator } from "./validation.js";
import type { ValidationResult } from "./validation.js";
import { ActionProgressSchema, CompletedActionProgressSchema } from "./action-progress.js";
import { SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { DeviceUnitSchema, ParallelUnitSchema } from "./execution-unit.js";
import { TaskPauseSchema } from "./task-state.js";

export const ActionResultSchema = Type.Object({
  schema_version: SchemaVersion, completed_at: Timestamp, progress: CompletedActionProgressSchema,
  evidence_ids: Type.Array(Uuid, { uniqueItems: true }),
}, { additionalProperties: false });
export const WaitDecisionSchema = Type.Object({
  schema_version: SchemaVersion, kind: Type.Literal(ActionDecisionKind.Wait), deadline_at: Timestamp,
  next_progress: ActionProgressSchema,
}, { additionalProperties: false });
export const DoneDecisionSchema = Type.Object({
  schema_version: SchemaVersion, kind: Type.Literal(ActionDecisionKind.Done), result: ActionResultSchema,
  next_progress: CompletedActionProgressSchema,
}, { additionalProperties: false });
export const PauseDecisionSchema = Type.Object({
  schema_version: SchemaVersion, kind: Type.Literal(ActionDecisionKind.Pause), pause: TaskPauseSchema,
  next_progress: ActionProgressSchema,
}, { additionalProperties: false });
export const NonVisualDecisionSchema = Type.Union([
  DeviceUnitSchema, ParallelUnitSchema, WaitDecisionSchema, DoneDecisionSchema, PauseDecisionSchema,
]);
export type ActionResult = DeepReadonly<Static<typeof ActionResultSchema>>;
export type WaitDecision = DeepReadonly<Static<typeof WaitDecisionSchema>>;
export type DoneDecision = DeepReadonly<Static<typeof DoneDecisionSchema>>;
export type PauseDecision = DeepReadonly<Static<typeof PauseDecisionSchema>>;
export type NonVisualDecision = DeepReadonly<Static<typeof NonVisualDecisionSchema>>;

function equalJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  const keys = Object.keys(left);
  return Array.isArray(left) === Array.isArray(right) && keys.length === Object.keys(right).length
    && keys.every((key) => Object.hasOwn(right, key) && equalJson(Reflect.get(left, key), Reflect.get(right, key)));
}

export function createNonVisualDecisionValidator(): (input: unknown) => ValidationResult<NonVisualDecision> {
  const validate = createValidator(NonVisualDecisionSchema);
  return (input) => {
    const checked = validate(input);
    if (!checked.valid) return checked;
    const decision = checked.value;
    if (decision.kind === ActionDecisionKind.Done && !equalJson(decision.result.progress, decision.next_progress)) {
      return { valid: false, issues: [{ path: "/result/progress", code: ActionDecisionValidationCode.ProgressMismatch, message: "完成结果与下一进度不一致。" }] };
    }
    return { valid: true, value: decision };
  };
}
