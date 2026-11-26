import { ClientPurpose } from "../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, OperationPhase, TerminalCode, type NativeResult } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";

export const calibrationMotion: ReadonlySet<NativeOperation> = new Set([
  NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove, NativeOperation.Valve,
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
  syringe: SyringeMove | null;
  registered: boolean;
  terminal: boolean;
  completed_seq: number | null;
  recovered: boolean;
};

function applyOriginalFact(attempt: CalibrationAttempt | undefined, { draft, receipt, service_instance_id }: DurableFact) {
  if (!attempt || draft.event_type === JournalEventType.SendIntent) return;
  const { payload, correlation } = draft;
  if (attempt.target_id !== payload.pico_request_id || attempt.service_instance_id !== service_instance_id
    || attempt.request_id !== correlation.request_id || payload.originating_communication_generation !== attempt.generation) return;
  if (draft.event_type === JournalEventType.ProtocolRegistered) attempt.registered = true;
  else if (draft.payload.observation.kind === ObservationKind.Terminal) {
    const result = draft.payload.observation.result;
    attempt.terminal = result.result_code === TerminalCode.Ok || result.effect === Effect.None;
    if (result.result_code === TerminalCode.Ok) attempt.completed_seq = receipt.record_seq;
  }
}

export function readCalibrationAttempts(facts: Iterable<DurableFact>): CalibrationAttempt[] {
  const attempts = new Map<string, CalibrationAttempt>();
  for (const fact of facts) {
    const { draft } = fact;
    const { correlation } = draft;
    if (correlation.purpose !== ClientPurpose.Management || correlation.task_id || !correlation.request_id) continue;
    if (draft.event_type === JournalEventType.SendIntent) {
      const { command, operation_id, pico_request_id } = draft.payload;
      if (calibrationMotion.has(command.operation)) {
        attempts.set(operation_id, { request_id: correlation.request_id, operation_id, service_instance_id: fact.service_instance_id,
          generation: draft.payload.communication_generation, target_id: pico_request_id, issued_seq: fact.receipt.record_seq,
          syringe: command.operation === NativeOperation.PumpMove && command.params.pump === DeviceResource.Syringe
            ? { steps: command.params.delta_steps, before_version: command.params.pump_version } : null,
          registered: false, terminal: false, completed_seq: null, recovered: false });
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
  const completed = attempts.filter(a => a.completed_seq !== null);
  return attempts.filter(a => !a.terminal && !a.recovered && (a.syringe !== null
    || !completed.some(next => next.generation !== a.generation && next.completed_seq! > a.issued_seq)));
}
