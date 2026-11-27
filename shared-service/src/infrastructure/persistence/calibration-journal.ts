import { RebuildStep, type CalibrationCase } from "../../../../contracts/src/calibration-disposition.js";
import { recordHomeFault, retainedHomeFault } from "./calibration-home-fault.js";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { CounterSource, Effect, EvidenceBasis, OperationPhase, ReferenceKind, TerminalCode, type NativeResult } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";

export const calibrationMotion: ReadonlySet<NativeOperation> = new Set([
  NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove, NativeOperation.Valve, NativeOperation.Reference,
]);

type SyringeMove = { steps: number; before_version: number };

export function recoveredPumpResult(result: NativeResult, target: number, expected: SyringeMove) {
  if (result.operation !== NativeOperation.Result || result.result_code !== TerminalCode.Ok) return null;
  const p = result.payload, original = p.original_data;
  if (p.target_id !== target || p.operation !== NativeOperation.PumpMove || p.phase !== OperationPhase.Terminal
    || p.result_code !== TerminalCode.Ok || original.effect !== Effect.Full || original.basis !== EvidenceBasis.Board
    || !("payload" in original) || !("board_delta" in original.payload)) return null;
  const motion = original.payload;
  const { steps, before_version } = expected;
  return motion.resource_version === before_version + 1 && motion.requested_steps === steps
    && motion.sent_steps === steps && motion.board_delta === steps ? motion : null;
}

export type CalibrationAttempt = {
  request_id: string;
  operation_id: string;
  service_instance_id: string;
  generation: string;
  target_id: number;
  issued_seq: number;
  steps: RebuildStep[];
  syringe: SyringeMove | null;
  registered: boolean;
  terminal: boolean;
  completed_seq: number | null;
  recovered: boolean;
  first_home_fault?: CalibrationCase["first_home_fault"];
};

function applyOriginalFact(attempt: CalibrationAttempt | undefined, { draft, receipt, service_instance_id }: DurableFact) {
  if (!attempt || draft.event_type === JournalEventType.SendIntent) return;
  const { payload, correlation } = draft;
  if (attempt.target_id !== payload.pico_request_id || attempt.service_instance_id !== service_instance_id
    || attempt.request_id !== correlation.request_id || payload.originating_communication_generation !== attempt.generation) return;
  if (draft.event_type === JournalEventType.ProtocolRegistered) attempt.registered = true;
  else if (draft.payload.observation.kind === ObservationKind.Terminal) {
    const result = draft.payload.observation.result;
    if (result.operation === NativeOperation.Home && "payload" in result && result.payload.first_fault)
      recordHomeFault(attempt, draft.payload.observed_at, result.payload.first_fault);
    attempt.terminal = result.result_code === TerminalCode.Ok || (result.effect === Effect.None && result.result_code !== TerminalCode.Failed);
    if (result.result_code === TerminalCode.Ok) attempt.completed_seq = receipt.record_seq;
  }
}

function affectedSteps(command: Send["payload"]["command"]): RebuildStep[] {
  if (command.operation === NativeOperation.PumpMove || command.operation === NativeOperation.Reference) return [RebuildStep.Pump];
  if (command.operation === NativeOperation.Valve) return [RebuildStep.Valve];
  if (command.operation === NativeOperation.MoveZ) return [RebuildStep.Z];
  if (command.operation === NativeOperation.MoveXy) return [...(command.params.dx ? [RebuildStep.X] : []), ...(command.params.dy ? [RebuildStep.Y] : [])];
  if (command.operation === NativeOperation.Home) {
    if (command.params.group === DeviceResource.X) return [RebuildStep.X];
    if (command.params.group === DeviceResource.Y) return [RebuildStep.Y];
    if (command.params.group === DeviceResource.Z) return [RebuildStep.Z];
  }
  return [RebuildStep.X, RebuildStep.Y];
}
function applyRetainedFault(fact: DurableFact, homes: ReadonlyMap<string, CalibrationAttempt>) {
  const { draft } = fact;
  if (draft.event_type !== JournalEventType.DeviceObservation || draft.payload.observation.kind !== ObservationKind.Terminal) return;
  const retained = retainedHomeFault(draft.payload.observation.result);
  if (!retained) return;
  const original = homes.get(`${draft.payload.originating_service_instance_id}/${draft.payload.originating_communication_generation}/${retained.id}`);
  if (original) recordHomeFault(original, draft.payload.observed_at, retained.sample);
}
export function readCalibrationAttempts(facts: Iterable<DurableFact>): CalibrationAttempt[] {
  const attempts = new Map<string, CalibrationAttempt>();
  const homes = new Map<string, CalibrationAttempt>();
  for (const fact of facts) {
    const { draft } = fact;
    const { correlation } = draft;
    applyRetainedFault(fact, homes);
    if (correlation.purpose !== ClientPurpose.Management || correlation.task_id || !correlation.request_id) continue;
    if (draft.event_type === JournalEventType.SendIntent) {
      const { command, operation_id, pico_request_id } = draft.payload;
      if (calibrationMotion.has(command.operation)) {
        const attempt = { request_id: correlation.request_id, operation_id, service_instance_id: fact.service_instance_id,
          generation: draft.payload.communication_generation, target_id: pico_request_id, issued_seq: fact.receipt.record_seq, steps: affectedSteps(command),
          syringe: command.operation === NativeOperation.PumpMove && command.params.pump === DeviceResource.Syringe
            ? { steps: command.params.delta_steps, before_version: command.params.pump_version } : null,
          registered: false, terminal: false, completed_seq: null, recovered: false };
        attempts.set(operation_id, attempt);
        if (command.operation === NativeOperation.Home) homes.set(`${attempt.service_instance_id}/${attempt.generation}/${attempt.target_id}`, attempt);
      }
      continue;
    }
    if (correlation.logical_operation_id && draft.event_type === JournalEventType.DeviceObservation
      && draft.payload.observation.kind === ObservationKind.Terminal) {
      const attempt = attempts.get(correlation.logical_operation_id);
      if (attempt?.registered && attempt.syringe && attempt.request_id === correlation.request_id
        && recoveredPumpResult(draft.payload.observation.result, attempt.target_id, attempt.syringe)) attempt.recovered = true;
      continue;
    }
    applyOriginalFact(attempts.get(draft.payload.operation_id), fact);
  }
  return [...attempts.values()];
}

export function pendingCalibrationAttempts(attempts: readonly CalibrationAttempt[]) {
  return attempts.filter(a => !a.terminal && !a.recovered);
}

export type SyringeZeroEvidence = {
  board_steps: number;
  upper: number;
  resource_version: number;
  readback_id: number;
  request_id: string;
};

type Send = Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>;
type Observation = Extract<DurableFact["draft"], { event_type: JournalEventType.DeviceObservation }>;

function belongsToSend(observation: Observation, send: Send) {
  const p = observation.payload;
  return p.operation_id === send.payload.operation_id && p.pico_request_id === send.payload.pico_request_id
    && p.originating_communication_generation === send.payload.communication_generation
    && p.observed_communication_generation === send.payload.communication_generation;
}

function syringeReferenceVersion(send: Send, draft: Observation) {
  if (!belongsToSend(draft, send) || draft.payload.observation.kind !== ObservationKind.Terminal
    || send.payload.command.operation !== NativeOperation.Reference) return null;
  const result = draft.payload.observation.result;
  const command = send.payload.command.params;
  return result.operation === NativeOperation.Reference && result.result_code === TerminalCode.Ok
    && result.effect === Effect.Full && result.basis === EvidenceBasis.Operator && result.payload.ref_kind === ReferenceKind.Manual
    && result.payload.reference_steps === command.position_steps && result.payload.resource_version === command.resource_version + 1
    ? result.payload.resource_version : null;
}

function syringeZeroReadback(send: Send, draft: Observation, upper: number, version: number): SyringeZeroEvidence | undefined {
  const { observation } = draft.payload;
  if (!belongsToSend(draft, send) || observation.kind !== ObservationKind.ResourceState || observation.resource !== DeviceResource.Syringe) return;
  const state = observation.state;
  if (state.ref_kind !== ReferenceKind.Manual || state.estimated_steps !== upper || state.resource_version !== version
    || state.board_steps === null || state.board_source !== CounterSource.Command || state.busy || state.fault_code !== "NONE") return;
  return { request_id: send.correlation.request_id!, board_steps: state.board_steps, upper, resource_version: version, readback_id: send.payload.pico_request_id };
}

export function readSyringeZero(facts: Iterable<DurableFact>): SyringeZeroEvidence | undefined {
  let reference: Send | undefined, readback: Send | undefined, upper = 0, version: number | null = null;
  let zero: SyringeZeroEvidence | undefined;
  for (const { draft } of facts) {
    if (draft.event_type === JournalEventType.SendIntent) {
      const { command, communication_generation } = draft.payload;
      if (command.operation === NativeOperation.Reference && command.params.resource === DeviceResource.Syringe) {
        const { purpose, task_id, request_id } = draft.correlation;
        reference = purpose === ClientPurpose.Management && !task_id && request_id ? draft : undefined;
        upper = command.params.position_steps;
        version = null;
        readback = undefined;
        zero = undefined;
      } else if (reference && version !== null && command.operation === NativeOperation.State && command.params.resource === DeviceResource.Syringe
        && draft.correlation.request_id === reference.correlation.request_id && communication_generation === reference.payload.communication_generation) {
        readback = draft;
      }
    } else if (reference && draft.event_type === JournalEventType.DeviceObservation) {
      if (version === null) version = syringeReferenceVersion(reference, draft);
      else if (readback) zero ??= syringeZeroReadback(readback, draft, upper, version);
    }
  }
  return zero;
}

export function xyHomeEvents(facts: Iterable<DurableFact>, generation: string) {
  const commands = new Map<string, Send>();
  const home = { [EvidenceBasis.Board]: { x: "", y: "" }, [EvidenceBasis.Software]: { x: "", y: "" } };
  for (const { draft, receipt } of facts) {
    if (draft.event_type === JournalEventType.SendIntent) {
      if (draft.payload.command.operation === NativeOperation.Home && draft.payload.communication_generation === generation)
        commands.set(draft.payload.operation_id, draft);
      continue;
    }
    if (draft.event_type !== JournalEventType.DeviceObservation || draft.payload.observation.kind !== ObservationKind.Terminal) continue;
    const send = commands.get(draft.payload.operation_id), result = draft.payload.observation.result;
    if (!send || !belongsToSend(draft, send) || send.payload.command.operation !== NativeOperation.Home
      || result.operation !== NativeOperation.Home || result.result_code !== TerminalCode.Ok || result.effect !== Effect.Full
      || (result.basis !== EvidenceBasis.Board && result.basis !== EvidenceBasis.Software)) continue;
    const group = send.payload.command.params.group;
    if (group === DeviceResource.X || group === "XY") home[result.basis].x = receipt.event_id;
    if (group === DeviceResource.Y || group === "XY") home[result.basis].y = receipt.event_id;
  }
  return home;
}
