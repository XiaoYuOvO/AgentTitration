import { randomUUID } from "node:crypto";
import { Effect, EvidenceBasis, MotionMode, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import type { Action } from "../../../contracts/src/plan.js";
import { StartupArmReservation } from "../../src/application/tasks/actions/startup-arm-transition.js";
import type { SavedStartupArmObservation, StartupArmDispatchBinding, StartupArmInput } from "../../src/application/tasks/actions/startup-arm-transition.js";
import { createStartupInspectionCommitInput } from "./startup-inspection-commit.js";
import { startupKnown } from "./startup-inspection.js";

export function createStartupArmInput(following?: readonly Action[]): StartupArmInput {
  const input = structuredClone(createStartupInspectionCommitInput(following));
  return { ...input, parent_node_id: randomUUID(), arm_node_id: randomUUID(),
    execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    device: { ...input.device, value: { ...input.device.value, mode: MotionMode.Unarmed, armed: startupKnown(false) } } };
}

export function createStartupArmSettlement(input = createStartupArmInput(), reservation = StartupArmReservation.create(input)) {
  const generation = input.device.value.communication_generation, version = input.device.value.protocol_state_version;
  if (generation === null || version === null) throw new Error("Startup ARM protocol state required.");
  const binding: StartupArmDispatchBinding = { ...input.execution_identity, service_instance_id: randomUUID(),
    communication_generation: generation, pico_request_id: 1 };
  const event_id = randomUUID();
  const saved = { fact: { event_id, fact_key: `${binding.operation_id}/terminal`, operation_id: binding.operation_id,
    originating_service_instance_id: binding.service_instance_id, originating_communication_generation: generation,
    observed_communication_generation: generation, pico_request_id: binding.pico_request_id,
    observed_at: new Date(input.now_ms + 1).toISOString(), evidence_id: randomUUID(),
    observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Arm,
      result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
      payload: { state_version: version + 1, mode: MotionMode.Idle } } } },
    receipt: { event_id, record_seq: 1, record_hash: "a".repeat(64), segment_id: randomUUID(), storage_epoch: 1 },
  } as const satisfies SavedStartupArmObservation;
  const current = { task: reservation.reservation.changes[0].replacement,
    device: reservation.reservation.changes[1].replacement, now_ms: input.now_ms + 10 };
  return { input, reservation, binding, saved, current, commit_id: randomUUID() };
}
