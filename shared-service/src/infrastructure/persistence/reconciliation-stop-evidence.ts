import { NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";

type Intent = Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>;
type Sent = Readonly<{ draft: Intent; event_id: string; record_seq: number }>;
export type ReconciliationStop = Readonly<{ event_id: string; service_instance_id: string }>;
export type ReconciliationIntent = Sent;

function validStopResult(fact: DurableFact) {
  if (fact.draft.event_type !== JournalEventType.DeviceObservation) return null;
  const observed = fact.draft.payload;
  if (observed.observation.kind !== ObservationKind.Terminal) return null;
  const result = observed.observation.result;
  if (result.operation !== NativeOperation.Halt || result.result_code !== TerminalCode.Ok
    || result.effect !== Effect.Full || result.basis !== EvidenceBasis.Board) return null;
  const { b1_stop_state, b2_stop_state, mode, target_id } = result.payload;
  if (b1_stop_state !== StopState.Confirmed || b2_stop_state !== StopState.Confirmed
    || (mode !== MotionMode.Hold && mode !== MotionMode.Fault)) return null;
  return { observed, target_id };
}

function registeredFor(fact: DurableFact, generation: string) {
  if (fact.draft.event_type !== JournalEventType.ProtocolRegistered) return null;
  const identity = fact.draft.payload;
  if (identity.originating_service_instance_id !== fact.service_instance_id
    || identity.originating_communication_generation !== generation || identity.observed_communication_generation !== generation) return null;
  return identity;
}

function matchingStop(fact: DurableFact, generation: string, halts: ReadonlyMap<string, Intent>,
  registered: ReadonlyMap<string, number>, affected: ReadonlyMap<string, Sent>): boolean {
  const terminal = validStopResult(fact);
  if (!terminal) return false;
  const { observed, target_id } = terminal;
  if (observed.originating_service_instance_id !== fact.service_instance_id || observed.originating_communication_generation !== generation
    || observed.observed_communication_generation !== generation || registered.get(observed.operation_id) !== observed.pico_request_id) return false;
  const halt = halts.get(observed.operation_id)?.payload;
  if (halt?.command.operation !== NativeOperation.Halt || halt.command.params.target_id !== target_id) return false;
  if (target_id === 0) return halt.target_operation_id === null;
  const target = halt.target_operation_id === null ? undefined : affected.get(halt.target_operation_id);
  return target?.draft.payload.pico_request_id === target_id;
}

export function latestReconciliationStop(facts: Iterable<DurableFact>, affected: ReadonlyMap<string, Sent>, generation: string | null): ReconciliationStop | null {
  if (generation === null || affected.size === 0) return null;
  const halts = new Map<string, Intent>();
  const registrations = new Map<string, number>();
  let through = 0;
  for (const intent of affected.values()) through = Math.max(through, intent.record_seq);
  let stop: ReconciliationStop | null = null;
  for (const fact of facts) {
    const { draft, receipt, service_instance_id } = fact;
    if (receipt.record_seq <= through) continue;
    if (draft.event_type === JournalEventType.SendIntent) {
      if (draft.payload.communication_generation !== generation) continue;
      if (draft.payload.command.operation === NativeOperation.Halt) halts.set(draft.payload.operation_id, draft);
      else if (draft.payload.member_effects.length > 0) stop = null;
      continue;
    }
    const registration = registeredFor(fact, generation);
    if (registration && halts.get(registration.operation_id)?.payload.pico_request_id === registration.pico_request_id) {
      registrations.set(registration.operation_id, registration.pico_request_id);
      continue;
    }
    if (matchingStop(fact, generation, halts, registrations, affected)) stop = { event_id: receipt.event_id, service_instance_id };
  }
  return stop;
}
