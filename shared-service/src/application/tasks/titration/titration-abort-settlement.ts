import { Board, DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { CounterSource, Effect, EvidenceBasis, MotionMode, StopState, TerminalCode } from "../../../../../contracts/src/device-results.js";
import type { AbortPayload } from "../../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import { requirePump, PumpContextErrorCode } from "../../actions/transfer/index.js";
import type { TitrationSegmentContext } from "./titration-segment-context.js";
import { nextPumpVersion as next, type PumpDispatchBinding, type SavedPumpObservation } from "../primitives/index.js";

export type TitrationAbortFacts = Readonly<{ original: SavedPumpObservation; control: SavedPumpObservation }>;

function terminal(saved: SavedPumpObservation, binding: PumpDispatchBinding) {
  const { fact, receipt } = saved;
  requirePump(fact.event_id === receipt.event_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation
    && fact.observed_communication_generation === binding.communication_generation && fact.observation.kind === ObservationKind.Terminal,
  PumpContextErrorCode.InvalidFact);
  return fact.observation.result;
}

function linkedResults(binding: PumpDispatchBinding, { original, control }: TitrationAbortFacts) {
  const target = terminal(original, binding), stop = terminal(control, binding);
  requirePump(original.fact.operation_id === binding.operation_id && original.fact.pico_request_id === binding.pico_request_id
    && control.fact.operation_id !== binding.operation_id && control.fact.pico_request_id > binding.pico_request_id
    && original.receipt.storage_epoch === control.receipt.storage_epoch && original.receipt.record_seq < control.receipt.record_seq,
  PumpContextErrorCode.InvalidFact);
  requirePump(target.operation === NativeOperation.PumpMove && target.result_code === TerminalCode.Aborted
    && stop.operation === NativeOperation.Abort && stop.result_code === TerminalCode.Ok && stop.effect === Effect.Full && stop.basis === EvidenceBasis.Board,
  PumpContextErrorCode.InvalidFact);
  return { target, payload: stop.payload };
}

function validateStop(before: TitrationSegmentContext, payload: AbortPayload): void {
  const profile = before.definition.snapshot.resource_profiles.SYRINGE;
  const stopped = profile.board === Board.B1 ? payload.b1_stop_state : payload.b2_stop_state;
  requirePump(profile.capabilities.abort && profile.capabilities.stop_feedback && profile.capabilities.counter && stopped === StopState.Confirmed
    && (payload.mode === MotionMode.Idle || payload.mode === MotionMode.Hold) && payload.state_version >= (before.device.value.protocol_state_version ?? 0),
  PumpContextErrorCode.InvalidFact);
}

function confirmedCount(before: TitrationSegmentContext, binding: PumpDispatchBinding, facts: TitrationAbortFacts) {
  const { target, payload } = linkedResults(binding, facts);
  validateStop(before, payload);
  const delta = payload.executed_steps, requested = before.command.params.delta_steps;
  const { operation: _operation, result_code, ...targetData } = target;
  requirePump(payload.target_id === binding.pico_request_id && payload.pump === DeviceResource.Syringe && payload.requested_steps === requested
    && payload.target_result_code === result_code && sameValue(payload.target_data, targetData)
    && payload.resource_version === target.payload.resource_version && payload.resource_version > before.command.params.pump_version,
  PumpContextErrorCode.InvalidFact);
  const stoppedBeforeBoardSend = delta === 0 && target.payload.sent_steps === 0 && target.basis === EvidenceBasis.Software;
  requirePump(delta !== null && Number.isInteger(delta) && Math.abs(delta) < Math.abs(requested) && (delta === 0 || Math.sign(delta) === Math.sign(requested))
    && (target.basis === EvidenceBasis.Board || stoppedBeforeBoardSend) && target.effect === (delta === 0 ? Effect.None : Effect.Partial)
    && target.payload.requested_steps === requested && target.payload.board_delta === delta, PumpContextErrorCode.InvalidFact);
  return { delta, payload };
}

export function projectTitrationAbort(before: TitrationSegmentContext, current: SimulationDeviceEntity, binding: PumpDispatchBinding, facts: TitrationAbortFacts) {
  const { delta, payload } = confirmedCount(before, binding, facts), steps = BigInt(Math.abs(delta));
  const path = before.path, previous = before.device.value.resources.SYRINGE;
  const remaining = adjustVolumeNl(path.syringe_contents.value.volume_nl, nominalVolumeNl(steps, before.definition.snapshot.calibrations.SYRINGE), -1);
  requirePump(remaining !== null && previous.position.knowledge === StateCertainty.Known, PumpContextErrorCode.InvalidFact);
  const version = next(current.value.device_state_version), liquidVersion = next(current.value.liquid_path.version);
  const eventIds = [facts.original.fact.event_id, facts.control.fact.event_id] as const;
  const known = <T>(value: T, basis: PhysicalBasis, evidence_ids: readonly string[] = eventIds) => ({
    knowledge: StateCertainty.Known, value, basis, evidence_ids, device_state_version: version, candidate: null, unknown_reason: null,
  } as const);
  const boardBasis = previous.counter_source === CounterSource.Encoder ? PhysicalBasis.BoardReported : PhysicalBasis.CommandDerived;
  const device: SimulationDeviceEntity = { ...current, version: next(current.version), value: { ...before.device.value,
    device_state_version: version, protocol_state_version: payload.state_version, mode: payload.mode,
    armed: known(payload.mode === MotionMode.Idle, PhysicalBasis.BoardReported, [eventIds[1]]),
    resources: { ...before.device.value.resources, SYRINGE: { ...previous, resource_version: payload.resource_version,
      position: known(previous.position.value + delta, PhysicalBasis.CommandDerived),
      board_position: previous.board_position.knowledge === StateCertainty.Known
        ? known(previous.board_position.value + delta, boardBasis) : previous.board_position,
      stopped: known(true, PhysicalBasis.BoardReported, [eventIds[1]]) } },
    liquid_path: { ...path, version: liquidVersion,
      syringe_contents: known({ ...path.syringe_contents.value, volume_nl: remaining }, PhysicalBasis.CommandDerived,
        [...new Set([...path.syringe_contents.evidence_ids, ...eventIds])]),
      skip_basis: path.skip_basis?.liquid_path_version === path.version && path.invalidated_by === null
        ? { ...path.skip_basis, liquid_path_version: liquidVersion } : path.skip_basis,
      evidence_ids: [...new Set([...path.evidence_ids, ...eventIds])] },
  } };
  return { device, steps, eventIds };
}
