import { EntityKind } from "../../../../contracts/src/common.js";
import { CommunicationState, CounterSource, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { DeviceStateOperation, DeviceStatePreparationSchema } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateCommit, DeviceStateObservation, DeviceStatePreparation } from "../../../../contracts/src/device-state-commit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { PhysicalBasis, PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDevice, ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";

const validateInput = createValidator(DeviceStatePreparationSchema), validateDevice = createValidator(SimulationDeviceEntitySchema);
type Known<T> = Readonly<{ knowledge: PhysicalKnowledge.Known; value: T; basis: PhysicalBasis; evidence_ids: readonly string[];
  device_state_version: number; candidate: null; unknown_reason: null }>;
type Physical<T> = Known<T> | Readonly<{ knowledge: PhysicalKnowledge.Unknown; value: null; basis: null;
  evidence_ids: readonly string[]; device_state_version: number; unknown_reason: PhysicalUnknownReason;
  candidate: Readonly<{ value: T; basis: PhysicalBasis; evidence_ids: readonly string[]; device_state_version: number }> | null }>;
function requireState(condition: boolean): asserts condition { if (!condition) throw new Error("Invalid current device observation."); }

export class DeviceStateContext {
  private constructor(readonly input: DeviceStatePreparation, readonly version: number) { Object.freeze(this); }
  static create(input: DeviceStatePreparation): DeviceStateContext {
    requireState(validateInput(input).valid);
    const copy = immutableCopy(input), device = copy.device, fact = copy.evidence.fact;
    requireState(device.version < Number.MAX_SAFE_INTEGER && device.value.device_state_version < Number.MAX_SAFE_INTEGER);
    requireState(fact.originating_communication_generation === fact.observed_communication_generation);
    requireState(device.value.communication_generation === null || device.value.communication_generation === fact.observed_communication_generation);
    requireState(fact.observation.state.state_version >= (device.value.protocol_state_version ?? 0));
    return new DeviceStateContext(copy, device.value.device_state_version + 1);
  }
  known<T>(value: T, basis: PhysicalBasis): Known<T> {
    return { knowledge: PhysicalKnowledge.Known, value, basis, evidence_ids: [this.input.evidence.event_id],
      device_state_version: this.version, candidate: null, unknown_reason: null };
  }
  reported<T extends NonNullable<unknown>>(value: T | null, previous: Physical<T>, basis: PhysicalBasis): Physical<T> {
    if (value !== null) return this.known(value, basis);
    const candidate = previous.knowledge === PhysicalKnowledge.Known ? { value: previous.value, basis: previous.basis,
      evidence_ids: previous.evidence_ids, device_state_version: previous.device_state_version } : previous.candidate;
    return { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [this.input.evidence.event_id],
      device_state_version: this.version, candidate, unknown_reason: PhysicalUnknownReason.EvidenceInvalidated };
  }
}
type StateKind = DeviceStateObservation["kind"];
type StateMap = { readonly [K in StateKind]: Extract<DeviceStateObservation, { kind: K }> };
abstract class StateProjector<K extends StateKind> {
  abstract readonly resource: DeviceResource.System | DeviceResource.Uv;
  abstract project(context: DeviceStateContext, observation: StateMap[K]): SimulationDevice;
}
class SystemStateProjector extends StateProjector<ObservationKind.SystemState> {
  override readonly resource = DeviceResource.System;
  override project(context: DeviceStateContext, { state }: StateMap[ObservationKind.SystemState]): SimulationDevice {
    requireState(state.comm_state === CommunicationState.Synced);
    return { ...context.input.device.value, device_state_version: context.version, protocol_state_version: state.state_version,
      communication_generation: context.input.evidence.fact.observed_communication_generation, comm_state: state.comm_state,
      mode: state.mode, armed: context.known(state.armed, PhysicalBasis.BoardReported) };
  }
}
class UvStateProjector extends StateProjector<ObservationKind.ResourceState> {
  override readonly resource = DeviceResource.Uv;
  override project(context: DeviceStateContext, { state }: StateMap[ObservationKind.ResourceState]): SimulationDevice {
    const current = context.input.device.value, previous = current.resources.UV;
    requireState(current.comm_state === CommunicationState.Synced && current.communication_generation !== null);
    requireState(state.resource_version >= (previous.resource_version ?? 0));
    const uv: ResourcePhysicalState = { resource_version: state.resource_version,
      reference: context.reported<Exclude<ReferenceKind, ReferenceKind.Unknown>>(state.ref_kind === ReferenceKind.Unknown ? null : state.ref_kind, previous.reference, PhysicalBasis.BoardReported),
      position: context.reported<number>(state.estimated_steps, previous.position, PhysicalBasis.CommandDerived),
      board_position: context.reported<number>(state.board_source === CounterSource.Unknown ? null : state.board_steps, previous.board_position,
        state.board_source === CounterSource.Command ? PhysicalBasis.CommandDerived : PhysicalBasis.BoardReported),
      counter_source: state.board_source, stopped: this.stopped(context, state, previous) };
    return { ...current, device_state_version: context.version, protocol_state_version: state.state_version, resources: { ...current.resources, UV: uv } };
  }
  private stopped(context: DeviceStateContext, state: StateMap[ObservationKind.ResourceState]["state"], previous: ResourcePhysicalState): ResourcePhysicalState["stopped"] {
    if (state.busy) return context.known(false, PhysicalBasis.BoardReported);
    if (state.resource_version === previous.resource_version) return previous.stopped;
    return context.reported<boolean>(null, previous.stopped, PhysicalBasis.BoardReported);
  }
}
const projectors: { readonly [K in StateKind]: StateProjector<K> } = Object.freeze({
  [ObservationKind.SystemState]: new SystemStateProjector(), [ObservationKind.ResourceState]: new UvStateProjector(),
});
function project<K extends StateKind>(kind: K, observation: StateMap[K], context: DeviceStateContext) { return projectors[kind].project(context, observation); }
export function prepareDeviceStateCommit(input: DeviceStatePreparation): DeviceStateCommit {
  const context = DeviceStateContext.create(input), { device, evidence, commit_id } = context.input, fact = evidence.fact;
  const replacement = { ...device, version: device.version + 1, value: project(fact.observation.kind, fact.observation, context) };
  requireState(validateDevice(replacement).valid);
  return { event_type: JournalEventType.DeviceStateCommitted, commit_id,
    correlation: { operation_id: fact.operation_id, communication_generation: fact.observed_communication_generation, pico_request_id: fact.pico_request_id },
    payload: { operation: DeviceStateOperation.Observe, mock: true, resource: projectors[fact.observation.kind].resource,
      service_instance_id: fact.originating_service_instance_id, communication_generation: fact.observed_communication_generation },
    input_event_ids: [evidence.event_id], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement }] };
}
