import { randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { TitrationSegmentWriteInput } from "../../../contracts/src/titration-segment.js";
import type { SavedVisionWindow } from "../../../contracts/src/vision-window-commit.js";
import { TitrationDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import type { TitrationSegmentExecutionRequest, TitrationSegmentExecutorOptions } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { TitrationSegmentReservation } from "../../src/application/tasks/titration/titration-segment-transition.js";
import { titrationSegmentEffectDraft } from "../../src/application/tasks/titration/titration-segment-effect-draft.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { titrationDispenseValveRuntime } from "./titration-dispense-valve.js";
import { visionBindingId } from "./titration-vision.js";
import { createVisionObservationSession, restoreVisionObservationJournal } from "./vision-ready-observation.js";
import type { VisionObservationJournal, VisionObservationSeed } from "./vision-ready-observation.js";

export function segmentExecutionRequest(window: SavedVisionWindow, volume_ml = 0.0001): TitrationSegmentExecutionRequest {
  const { binding, dose_epoch } = window.commit.payload;
  return { request: { service_instance_id: binding.service_instance_id, request_id: randomUUID(), task_id: binding.task_id,
    action_id: binding.action_id, vision_session_id: binding.vision_session_id, plan_revision: binding.plan_revision,
    dose_epoch, logical_operation_id: randomUUID(), volume_ml }, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() };
}
export function segmentWriteInput(input: TitrationSegmentExecutionRequest, now_ms: number): TitrationSegmentWriteInput {
  return { request: input.request, execution_identity: input.execution_identity, commit_id: input.reserve_commit_id, now_ms };
}
export async function openSegmentWindow(env: VisionObservationJournal, binding_id = visionBindingId) {
  const observation = createVisionObservationSession(env, binding_id);
  try {
    await observation.session.prepare(observation.request);
    if ((await env.writer.recordVisionReady(observation.session, binding_id)).status !== WriteStatus.Durable) throw new Error("Durable segment vision readiness required.");
    const identity = { commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)) };
    if ((await env.writer.openVisionWindow(observation.session, binding_id, identity)).status !== WriteStatus.Durable) throw new Error("Durable segment window required.");
    const window = env.writer.readLatestVisionWindow(env.current().task.entity_id);
    if (!window) throw new Error("Published segment window required.");
    return { session: observation.session, vision: observation.vision, binding_id, window };
  } catch (error) { observation.session.release(binding_id); throw error; }
}
export async function restoreSegmentWindow(seed: VisionObservationSeed) {
  const env = await restoreVisionObservationJournal(seed);
  return { ...env, ...await openSegmentWindow(env) };
}
export function segmentReservationDraft(env: VisionObservationJournal & { window: SavedVisionWindow }, input = segmentExecutionRequest(env.window)) {
  const current = env.current(), now_ms = Math.max(Date.now(), Date.parse(current.task.value.updated_at));
  const generation = current.device.value.communication_generation;
  if (generation === null) throw new Error("Segment communication generation required.");
  const reservation = TitrationSegmentReservation.create({ ...current, window: env.window, request: input.request, execution_identity: input.execution_identity, now_ms });
  const draft = titrationSegmentEffectDraft(reservation.reservation, { commit_id: input.reserve_commit_id, window_commit_id: env.window.commit.commit_id,
    binding: env.window.commit.payload.binding, request: input.request, execution_identity: input.execution_identity, communication_generation: generation, now_ms });
  return { input, reservation, draft, write: segmentWriteInput(input, now_ms) };
}
export async function titrationSegmentRuntime(completed_intake = false, remaining_numerator = "1151", operation_delay_ms?: number) {
  const env = await titrationDispenseValveRuntime(completed_intake, remaining_numerator, operation_delay_ms);
  try {
    const result = await new TitrationDispenseValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error("Durable Worker Vision/Done required.");
    const current = env.current(), inventory_ids = env.input.inventories.map(value => value.entity_id);
    const journal: VisionObservationJournal = { files: env.files, codec: env.codec, writer: env.writer, current: env.current,
      service_instance_id: env.options.service_instance_id, segment: env.segment, inventory_ids };
    const seed: VisionObservationSeed = { bytes: Buffer.from(env.files.bytes), service_instance_id: journal.service_instance_id,
      segment: env.segment, task_id: current.task.entity_id, device_id: current.device.entity_id, inventory_ids };
    const opened = await openSegmentWindow(journal);
    const options: TitrationSegmentExecutorOptions = { ...env.options, store: env.writer };
    return { ...env, ...journal, ...opened, seed, options, request: (volume_ml = 0.0001) => segmentExecutionRequest(opened.window, volume_ml) };
  } catch (error) { await env.port.close(); throw error; }
}
