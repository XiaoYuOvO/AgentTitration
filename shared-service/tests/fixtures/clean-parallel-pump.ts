import { OperationPhase, Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { CleanIntakePumpReservation } from "../../src/application/tasks/cleaning/clean-intake-pump-transition.js";
import { CleanWaitDecisionKind, prepareCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { CleanValveReservation } from "../../src/application/tasks/cleaning/clean-valve-transition.js";
import type { CleanParallelUnit, CleanParallelFacts } from "../../src/application/tasks/cleaning/clean-parallel-support.js";
import type { PumpDispatchBinding, SavedPumpObservation } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { fixtureId } from "./action-context.js";
import { createCleanIntakePumpContext } from "./clean-intake-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export const cleanParallelBinding: PumpDispatchBinding = { ...waterPumpBinding, unit_id: fixtureId(4801), operation_id: fixtureId(4802), pico_request_id: 10 };
export function createCleanParallelContext(seed: ActionContext = createCleanIntakePumpContext()): ActionContext {
  const base = { ...seed, device: { ...seed.device, value: { ...seed.device.value,
    resources: { ...seed.device.value.resources, WATER: structuredClone(seed.device.value.resources.SYRINGE) },
    capabilities: { ...seed.device.value.capabilities, WATER: { ...seed.device.value.capabilities.SYRINGE }, PAR_SYRINGE_WATER: { ...seed.device.value.capabilities.SYRINGE } } } } };
  const intake = CleanIntakePumpReservation.create(base), pending = intake.reservation.changes;
  const filled = intake.settle({ task: pending[0].replacement, device: pending[1].replacement, inventory: pending[2].replacement, now_ms: 4000 },
    waterPumpBinding, createWaterPumpObservation(intake), fixtureId(4803)), changes = filled.changes;
  const ready = { ...base, task: changes[0].replacement, device: changes[1].replacement,
    inventories: base.inventories.map(value => value.entity_id === changes[2].entity_id ? changes[2].replacement : value), now_ms: 4500 };
  const waited = prepareCleanWait(ready, fixtureId(4804), { operation_id: fixtureId(4805) });
  if (waited.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due clean wait required.");
  const valveInput = { ...ready, task: waited.draft.changes[0].replacement, execution_identity: { unit_id: fixtureId(4806), operation_id: fixtureId(4807) } };
  const valve = CleanValveReservation.create(valveInput), reserved = valve.reservation.changes, saved = createWaterValveObservation(valve);
  const selected = valve.settle({ task: reserved[0].replacement, device: reserved[1].replacement, now_ms: 5000 },
    { ...waterValveBinding, ...valveInput.execution_identity }, { ...saved, fact: { ...saved.fact, observed_at: "1970-01-01T00:00:05.000Z" } }, fixtureId(4808));
  return { ...ready, task: selected.changes[0].replacement, device: selected.changes[1].replacement, now_ms: 6000,
    execution_identity: { unit_id: cleanParallelBinding.unit_id, operation_id: cleanParallelBinding.operation_id, pause_id: fixtureId(4809) } };
}
export function createCleanParallelFacts(reservation: Readonly<{ unit: CleanParallelUnit }>): CleanParallelFacts {
  const unit = reservation.unit;
  const member = (index: 0 | 1) => {
    const command = unit.command.params.members[index];
    return { index, phase: OperationPhase.Terminal, operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok, effect: Effect.Full,
      basis: EvidenceBasis.Software, reason: "NONE", payload: { resource_version: command.params.pump_version + 2, requested_steps: command.params.delta_steps,
        sent_steps: command.params.delta_steps, board_delta: command.params.delta_steps } } as const;
  };
  const members = [member(0), member(1)] as const;
  const saved = (index: number, observation: SavedPumpObservation["fact"]["observation"]): SavedPumpObservation => {
    const event_id = fixtureId(4820 + index);
    return { receipt: { event_id, record_seq: 20 + index, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 }, fact: {
      event_id, operation_id: unit.operation_id, fact_key: `${unit.operation_id}/${index}`, evidence_id: fixtureId(4830 + index),
      originating_service_instance_id: cleanParallelBinding.service_instance_id, originating_communication_generation: cleanParallelBinding.communication_generation,
      observed_communication_generation: cleanParallelBinding.communication_generation, pico_request_id: cleanParallelBinding.pico_request_id,
      observed_at: "1970-01-01T00:00:06.500Z", observation } };
  };
  return { members: [saved(0, { kind: ObservationKind.Member, member: members[0] }), saved(1, { kind: ObservationKind.Member, member: members[1] })],
    group: saved(2, { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Parallel, result_code: TerminalCode.Ok, effect: Effect.Full,
      basis: EvidenceBasis.Software, reason: "NONE", payload: { count: 2, members } } }) };
}
