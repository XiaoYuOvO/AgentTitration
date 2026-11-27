import { Value } from "@sinclair/typebox/value";
import { ActionType, PlanSchema, type Action, type Plan } from "../../../contracts/src/plan.js";
import type { Translate } from "./locale.js";

export enum StepField {
  Target = "target_tube", Volume = "volume_ml", X = "x", Y = "y", Depth = "depth_z", Immersion = "immersion_mm", Clean = "post_clean_count",
  Residue = "residue_policy", Cycles = "cycles", Seconds = "seconds", Project = "vision_project_id", Version = "vision_project_version",
}
const f = StepField;
const transfer = [f.X, f.Y, f.Depth, f.Immersion, f.Volume, f.Target, f.Clean];
export const stepFields: Record<ActionType, readonly StepField[]> = {
  [ActionType.Start]: [], [ActionType.Add]: transfer, [ActionType.Dropwise]: transfer,
  [ActionType.Titrate]: [...transfer, f.Project, f.Version, f.Residue], [ActionType.Water]: [f.Target, f.Volume],
  [ActionType.Clean]: [f.Cycles], [ActionType.Uv]: [f.Volume], [ActionType.Shake]: [f.Cycles], [ActionType.Wait]: [f.Seconds],
};
export type Step = { key: string; expanded: boolean; action: ActionType; fields: Partial<Record<StepField, string>> };
export type Tube = { key: string; id: string; ml: string };
export function blankStep(action = ActionType.Water): Step { return { key: crypto.randomUUID(), expanded: true, action, fields: {} }; }
export function readStep(action: Action): Step {
  const step = blankStep(action.action);
  const values = { ...action, ...("source" in action ? action.source : {}) };
  for (const field of stepFields[action.action]) {
    const value: unknown = Reflect.get(values, field);
    if (value !== undefined) step.fields[field] = String(value);
  }
  return { ...step, expanded: false };
}
function actionInput(step: Step) {
  const input: Record<string, unknown> = { action: step.action };
  const source: Record<string, number> = {};
  for (const field of stepFields[step.action]) {
    const raw = step.fields[field]?.trim();
    if (!raw) continue;
    if (field === f.X || field === f.Y || field === f.Depth || field === f.Immersion) source[field] = Number(raw);
    else input[field] = field === f.Project || field === f.Residue ? raw : Number(raw);
  }
  if (Object.keys(source).length) input.source = source;
  return input;
}
export function buildPlan(steps: Step[], tubes: Tube[], t: Translate): Plan {
  const volumes: Record<string, number> = {};
  for (const tube of tubes) {
    if (!/^(0|[1-9]\d*)$/.test(tube.id) || !tube.ml.trim() || Object.hasOwn(volumes, tube.id)) throw new Error(t("invalidTubes"));
    volumes[tube.id] = Number(tube.ml);
  }
  const plan = { move_list: steps.map(actionInput), initial_volumes_ml: volumes };
  if (!Value.Check(PlanSchema, plan)) throw new Error(t("invalidSteps"));
  return plan;
}
