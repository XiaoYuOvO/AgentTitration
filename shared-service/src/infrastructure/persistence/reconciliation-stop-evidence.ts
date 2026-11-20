import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { CommunicationState, Effect, EvidenceBasis, MotionMode, ResultPresence, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";

const readOnlyOperations = new Set([NativeOperation.Ping, NativeOperation.State, NativeOperation.Result, NativeOperation.Capabilities]);

type Intent = Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>;
type Sent = Readonly<{ draft: Intent; event_id: string; record_seq: number }>;
export type ReconciliationStop = Readonly<{ event_id: string; service_instance_id: string; state_version: number;
  system_state_event_id?: string }>;
export type ReconciliationIntent = Sent;

function validStopResult(fact: DurableFact) {
  if (fact.draft.event_type !== JournalEventType.DeviceObservation) return null;
  const observed = fact.draft.payload;
  if (observed.observation.kind !== ObservationKind.Terminal) return null;
  const result = observed.observation.result;
  if (result.operation !== NativeOperation.Halt || result.result_code !== TerminalCode.Ok
    || result.effect !== Effect.Full || result.basis !== EvidenceBasis.Board) return null;
  const { b1_stop_state, b2_stop_state, mode, target_id, state_version } = result.payload;
  if (b1_stop_state !== StopState.Confirmed || b2_stop_state !== StopState.Confirmed
    || (mode !== MotionMode.Hold && mode !== MotionMode.Fault)) return null;
  return { observed, target_id, state_version };
}

function registeredFor(fact: DurableFact, generation: string) {
  if (fact.draft.event_type !== JournalEventType.ProtocolRegistered) return null;
  const identity = fact.draft.payload;
  if (identity.originating_service_instance_id !== fact.service_instance_id
    || identity.originating_communication_generation !== generation || identity.observed_communication_generation !== generation) return null;
  return identity;
}

function matchedStop(fact: DurableFact, command: Intent["payload"], affected: ReadonlyMap<string, Sent>): ReconciliationStop | null {
  const terminal = validStopResult(fact);
  if (!terminal || command.command.operation !== NativeOperation.Halt || command.command.params.target_id !== terminal.target_id) return null;
  const target = command.target_operation_id === null ? undefined : affected.get(command.target_operation_id);
  const valid = terminal.target_id === 0 ? command.target_operation_id === null : target?.draft.payload.pico_request_id === terminal.target_id;
  return valid ? { event_id: fact.receipt.event_id, service_instance_id: fact.service_instance_id, state_version: terminal.state_version } : null;
}

function observedCommand(fact: DurableFact, generation: string, intents: ReadonlyMap<string, Intent>, registered: ReadonlyMap<string, number>) {
  if (fact.draft.event_type !== JournalEventType.DeviceObservation) return null;
  const observed = fact.draft.payload;
  if (observed.originating_service_instance_id !== fact.service_instance_id || observed.originating_communication_generation !== generation
    || observed.observed_communication_generation !== generation || registered.get(observed.operation_id) !== observed.pico_request_id) return null;
  return intents.get(observed.operation_id)?.payload ?? null;
}

function confirmsIdle(fact: DurableFact, stop: ReconciliationStop): boolean {
  if (fact.draft.event_type !== JournalEventType.DeviceObservation || fact.service_instance_id !== stop.service_instance_id) return false;
  const { observation } = fact.draft.payload;
  if (observation.kind !== ObservationKind.SystemState) return false;
  const { state } = observation;
  return state.state_version === stop.state_version && state.comm_state === CommunicationState.Synced && !state.armed
    && (state.mode === MotionMode.Hold || state.mode === MotionMode.Fault) && state.active_id === 0 && state.active_count === 0
    && state.active_control_id === 0 && state.active_operation === ResultPresence.None && state.active_control_operation === ResultPresence.None;
}

function afterObservation(fact: DurableFact, observed: Intent["payload"], affected: ReadonlyMap<string, Sent>,
  stop: ReconciliationStop | null): ReconciliationStop | null {
  const confirmed = matchedStop(fact, observed, affected);
  if (confirmed) return confirmed;
  if (!stop || observed.command.operation !== NativeOperation.State || fact.draft.event_type !== JournalEventType.DeviceObservation
    || fact.draft.payload.observation.kind !== ObservationKind.SystemState) return stop;
  if (confirmsIdle(fact, stop)) return { ...stop, system_state_event_id: fact.receipt.event_id };
  return { event_id: stop.event_id, service_instance_id: stop.service_instance_id, state_version: stop.state_version };
}

export function latestReconciliationStop(facts: Iterable<DurableFact>, affected: ReadonlyMap<string, Sent>, generation: string | null): ReconciliationStop | null {
  if (generation === null || affected.size === 0) return null;
  const intents = new Map<string, Intent>();
  const registrations = new Map<string, number>();
  let through = 0;
  for (const intent of affected.values()) through = Math.max(through, intent.record_seq);
  let stop: ReconciliationStop | null = null;
  for (const fact of facts) {
    const { draft, receipt } = fact;
    if (receipt.record_seq <= through) continue;
    if (draft.event_type === JournalEventType.SendIntent) {
      if (draft.payload.communication_generation !== generation) continue;
      const { command, operation_id } = draft.payload;
      if (command.operation === NativeOperation.Halt) {
        stop = null;
        intents.set(operation_id, draft);
      } else if (command.operation === NativeOperation.State && command.params.resource === DeviceResource.System) {
        intents.set(operation_id, draft);
      } else if (!readOnlyOperations.has(command.operation)) stop = null;
      continue;
    }
    const registration = registeredFor(fact, generation);
    if (registration && intents.get(registration.operation_id)?.payload.pico_request_id === registration.pico_request_id) {
      registrations.set(registration.operation_id, registration.pico_request_id);
      continue;
    }
    const observed = observedCommand(fact, generation, intents, registrations);
    if (observed) stop = afterObservation(fact, observed, affected, stop);
  }
  return stop;
}
