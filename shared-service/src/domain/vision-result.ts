import { DeviceResource } from "../../../contracts/src/device.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { SimulationTask } from "../../../contracts/src/simulation-task.js";
import type { VisionBinding } from "../../../contracts/src/vision-session.js";
import type { VisionModelSnapshot } from "../../../contracts/src/vision-project.js";
import type { SavedVisionResult, VisionResultPayload } from "../../../contracts/src/vision-result.js";

type Result = VisionResultPayload["result"];

function validTimeline(result: Result, model: VisionModelSnapshot) {
  const start = Date.parse(result.started_at), end = Date.parse(result.ended_at);
  const labels = new Set(model.labels.map(row => row.label_id));
  let previous = start;
  for (const sample of result.samples) {
    const time = Date.parse(sample.observed_at);
    if (time < previous || time > end || !labels.has(sample.label_id)) return false;
    previous = time;
  }
  return start <= end;
}

export function currentVisionAction(task: SimulationTask, binding: VisionBinding) {
  const progress = task.progress;
  return (task.status === TaskStatus.Running || task.status === TaskStatus.Paused) && task.plan_revision === binding.plan_revision && task.action_index === binding.action_index &&
    progress?.action === ActionType.Titrate && progress.action_id === binding.action_id && progress.vision_session_id === binding.vision_session_id;
}

function fixedProject(task: SimulationTask, binding: VisionBinding) {
  const action = task.plan.move_list[binding.action_index];
  if (action?.action !== ActionType.Titrate || action.vision_project_id !== binding.vision_project_id || action.vision_project_version !== binding.vision_project_version) return;
  const project = task.acceptance_resources?.projects.find(p => p.vision_project_id === binding.vision_project_id && p.vision_project_version === binding.vision_project_version);
  return project?.content_hash === binding.project_hash ? project : undefined;
}

function validEndpoint(task: SimulationTask, binding: VisionBinding, result: Result) {
  const endpoint = fixedProject(task, binding)?.content.end_points[result.endpoint_index];
  const id = result.model_id.toLowerCase();
  const model = task.acceptance_resources?.models.find(m => m.model_id.toLowerCase() === id);
  return endpoint?.model_id.toLowerCase() === id && endpoint.end_point_label_id === result.label_id &&
    (endpoint.sample_volume_ml !== null || result.concentration_mol_l === null) && model !== undefined && validTimeline(result, model);
}

function meteringFor(task: SimulationTask, actionId: string, previous: SavedVisionResult | undefined) {
  const budget = task.budgets.find(item => item.action_id === actionId), calibration = task.snapshot.calibrations[DeviceResource.Syringe];
  if (!budget || budget.reserved_steps !== "0" || budget.calibration_id !== calibration.calibration_id || budget.calibration_version !== calibration.version) return;
  const steps = BigInt(budget.used_steps) - BigInt(previous?.metering.cumulative_steps ?? "0");
  if (steps < 0n) return;
  const { calibration_id, version, reference_nl, reference_steps } = calibration;
  return { calibration_id, version, reference_nl, reference_steps, cumulative_steps: budget.used_steps, endpoint_steps: String(steps) };
}

export function prepareVisionResult(task: SimulationTask, binding: VisionBinding, progress_seq: number, result: Result,
  previous: SavedVisionResult | undefined): VisionResultPayload | undefined {
  const index = previous ? previous.result.endpoint_index + 1 : 0;
  if (result.endpoint_index !== index || task.inflight_unit || task.progress_seq !== progress_seq || !currentVisionAction(task, binding) || !validEndpoint(task, binding, result)) return;
  const metering = meteringFor(task, binding.action_id, previous);
  return metering && { binding, progress_seq, result, metering };
}
