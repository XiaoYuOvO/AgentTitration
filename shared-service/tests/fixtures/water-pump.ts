import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import type { PumpDispatchBinding, SavedPumpObservation } from "../../src/application/tasks/transfer/water-pump-transition.js";
import type { SyringePumpUnit } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { WaterValveReservation } from "../../src/application/tasks/transfer/water-valve-transition.js";
import { fixtureId } from "./action-context.js";
import { createWaterValveContext, createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export const waterPumpBinding: PumpDispatchBinding = { ...waterValveBinding, unit_id: fixtureId(1401), operation_id: fixtureId(1402), pico_request_id: 8 };
export function createWaterPumpContext(): ActionContext {
  const base = createWaterValveContext(), axis = base.device.value.resources.X;
  if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known axis unavailable.");
  const input = { ...base, device: { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, SYRINGE: base.device.value.capabilities.X },
    resources: { ...base.device.value.resources, SYRINGE: { ...axis, position: { ...axis.position, value: 100 }, board_position: { ...axis.board_position, value: 0 } } } } } };
  const valve = WaterValveReservation.create(input), changes = valve.reservation.changes;
  const settled = valve.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 1500 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(1400));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id, pause_id: fixtureId(1403) } };
}
export function createWaterPumpObservation(reservation: Readonly<{ unit: Pick<SyringePumpUnit, "command" | "operation_id"> }>): SavedPumpObservation {
  const command = reservation.unit.command, event_id = fixtureId(1410);
  return { receipt: { event_id, record_seq: 12, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 }, fact: {
    event_id, operation_id: reservation.unit.operation_id, evidence_id: fixtureId(1411), fact_key: `${reservation.unit.operation_id}/terminal`,
    originating_service_instance_id: waterPumpBinding.service_instance_id, originating_communication_generation: waterPumpBinding.communication_generation,
    observed_communication_generation: waterPumpBinding.communication_generation, pico_request_id: waterPumpBinding.pico_request_id,
    observed_at: "1970-01-01T00:00:02.000Z", observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove,
      result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Software, reason: "NONE", payload: {
        resource_version: command.params.pump_version + 2, requested_steps: command.params.delta_steps, sent_steps: command.params.delta_steps, board_delta: command.params.delta_steps,
      } } },
  } };
}
