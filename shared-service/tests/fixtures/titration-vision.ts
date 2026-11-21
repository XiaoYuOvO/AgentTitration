import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { TitrationVisionInput } from "../../src/application/actions/titration-vision-context.js";
import { TitrationDispenseValveReservation } from "../../src/application/tasks/titration/titration-dispense-valve-transition.js";
import type { VisionPreparationRequest } from "../../src/application/tasks/titration/titration-vision-session.js";
import type { Clock } from "../../src/ports/clock.js";
import { fixtureId } from "./action-context.js";
import { createTitrationDispenseValveInput } from "./titration-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export const visionServiceId = fixtureId(7400);
export const visionConnectionId = fixtureId(7401);
export const visionBindingId = fixtureId(7402);

export async function createTitrationVisionInput(completed_intake = false) {
  const input = await createTitrationDispenseValveInput(completed_intake), reservation = TitrationDispenseValveReservation.create(input);
  const pending = { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
  const settled = reservation.settle(pending, waterValveBinding, createWaterValveObservation(reservation), fixtureId(7403));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 23000 });
}
export function visionParent(input: TitrationVisionInput) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.stage !== TitrationStage.Vision || progress.transfer_progress?.stage !== TransferStage.Done)
    throw new Error("Settled titration Vision/Done required.");
  return progress;
}
export function visionRequest(input: TitrationVisionInput, binding_id = visionBindingId): VisionPreparationRequest {
  const parent = visionParent(input);
  return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version, binding_id,
    identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.node_id, vision_session_id: parent.vision_session_id } };
}

type Sleeper = { deadline: number; finish(error?: unknown): void };
export class VisionTestClock implements Clock {
  private time = 0;
  private readonly sleepers = new Set<Sleeper>();
  readonly durations: number[] = [];
  now(): number { return this.time; }
  monotonicNow(): number { return this.time; }
  sleep(duration_ms: number, signal?: AbortSignal): Promise<void> {
    this.durations.push(duration_ms);
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (duration_ms === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const abort = () => sleeper.finish(signal?.reason);
      const sleeper: Sleeper = { deadline: this.time + duration_ms, finish: error => {
        if (!this.sleepers.delete(sleeper)) return;
        signal?.removeEventListener("abort", abort);
        if (error === undefined) resolve(); else reject(error);
      } };
      this.sleepers.add(sleeper); signal?.addEventListener("abort", abort, { once: true });
    });
  }
  advance(duration_ms: number): void {
    this.time += duration_ms;
    for (const sleeper of [...this.sleepers]) if (sleeper.deadline <= this.time) sleeper.finish();
  }
  pending(): number { return this.sleepers.size; }
}
export async function flushVisionMicrotasks(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}
