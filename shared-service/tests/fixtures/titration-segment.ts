import { randomUUID } from "node:crypto";
import { ActionType } from "../../../contracts/src/plan.js";
import type { SavedVisionWindow } from "../../../contracts/src/vision-window-commit.js";
import type { TitrationSegmentRequest } from "../../../contracts/src/titration-segment.js";
import { prepareVisionWindowCommit } from "../../src/application/tasks/core/prepare-vision-window.js";
import type { TitrationSegmentInput } from "../../src/application/tasks/titration/titration-segment-context.js";
import type { TitrationSegmentReservation } from "../../src/application/tasks/titration/titration-segment-transition.js";
import type { PumpDispatchBinding, SavedPumpObservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import { pureVisionWindowFixture } from "./vision-window.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";

export async function createTitrationSegmentFixture(completed_intake = false) {
  const fixture = await pureVisionWindowFixture(completed_intake);
  if (!completed_intake) {
    Reflect.set(fixture.input.device.value.resources.SYRINGE.position, "value", 100);
    Reflect.set(fixture.input.device.value.resources.SYRINGE.board_position, "value", 100);
  }
  const draft = prepareVisionWindowCommit(fixture.input, fixture.saved, fixture.identity);
  const window: SavedVisionWindow = { commit: draft, receipt: { event_id: randomUUID(), record_seq: 20,
    record_hash: "b".repeat(64), segment_id: randomUUID(), storage_epoch: 1 } };
  const binding = draft.payload.binding;
  const request: TitrationSegmentRequest = { service_instance_id: binding.service_instance_id, request_id: randomUUID(),
    task_id: binding.task_id, action_id: binding.action_id, vision_session_id: binding.vision_session_id,
    plan_revision: binding.plan_revision, dose_epoch: draft.payload.dose_epoch, logical_operation_id: randomUUID(), volume_ml: 0.0001 };
  const input: TitrationSegmentInput = { task: draft.changes[0].replacement, device: fixture.input.device, window, request,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id }, now_ms: 31000 };
  return structuredClone({ input, inventories: fixture.input.inventories });
}

export function segmentParent(input: Pick<TitrationSegmentInput, "task">) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed) throw new Error("Active titration required.");
  return progress;
}

export function matchSegmentWindowTask(input: TitrationSegmentInput): void {
  Reflect.set(input.window.commit.changes[0], "replacement", structuredClone(input.task));
}

export function segmentCurrent(reservation: TitrationSegmentReservation) {
  return { task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 32000 };
}

export function segmentPumpObservation(input: TitrationSegmentInput, reservation: TitrationSegmentReservation) {
  const communication_generation = input.device.value.communication_generation;
  if (communication_generation === null) throw new Error("Current communication generation required.");
  const binding: PumpDispatchBinding = { ...waterPumpBinding, service_instance_id: input.window.commit.payload.binding.service_instance_id,
    communication_generation };
  const original = createWaterPumpObservation(reservation);
  const saved: SavedPumpObservation = { ...original, fact: { ...original.fact,
    originating_service_instance_id: binding.service_instance_id, originating_communication_generation: communication_generation,
    observed_communication_generation: communication_generation } };
  return { binding, saved };
}
