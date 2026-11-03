import { EntityKind } from "../../../../contracts/src/common.js";
import { CapabilityUnit, CommunicationState, CounterSource, Effect, EvidenceBasis, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../../contracts/src/device.js";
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
    return new DeviceStateContext(copy, device.value.device_state_version + 1);
  }
  protocol(version: number): void { requireState(version >= (this.input.device.value.protocol_state_version ?? 0)); }
  connected(): void { requireState(this.input.device.value.comm_state === CommunicationState.Synced && this.input.device.value.communication_generation !== null); }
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
  abstract matches(command: NativeCommandDescription, observation: StateMap[K]): boolean;
}
class SystemStateProjector extends StateProjector<ObservationKind.SystemState> {
  override readonly resource = DeviceResource.System;
  override matches(command: NativeCommandDescription): boolean { return command.operation === NativeOperation.State && command.params.resource === this.resource; }
  override project(context: DeviceStateContext, { state }: StateMap[ObservationKind.SystemState]): SimulationDevice {
    context.protocol(state.state_version);
    requireState(state.comm_state === CommunicationState.Synced);
    return { ...context.input.device.value, device_state_version: context.version, protocol_state_version: state.state_version,
      communication_generation: context.input.evidence.fact.observed_communication_generation, comm_state: state.comm_state,
      mode: state.mode, armed: context.known(state.armed, PhysicalBasis.BoardReported) };
  }
}
class UvStateProjector extends StateProjector<ObservationKind.ResourceState> {
  override readonly resource = DeviceResource.Uv;
  override matches(command: NativeCommandDescription): boolean { return command.operation === NativeOperation.State && command.params.resource === this.resource; }
  override project(context: DeviceStateContext, { state }: StateMap[ObservationKind.ResourceState]): SimulationDevice {
    const current = context.input.device.value, previous = current.resources.UV;
    context.protocol(state.state_version); context.connected();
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
type TerminalOperation = StateMap[ObservationKind.Terminal]["result"]["operation"];
type TerminalMap = { readonly [O in TerminalOperation]: Extract<StateMap[ObservationKind.Terminal]["result"], { operation: O }> };
abstract class TerminalProjector<O extends TerminalOperation> {
  abstract matches(command: NativeCommandDescription, result: TerminalMap[O]): boolean;
  abstract project(context: DeviceStateContext, result: TerminalMap[O]): SimulationDevice;
}
class UvCapabilityProjector extends TerminalProjector<NativeOperation.Capabilities> {
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Capabilities]): boolean {
    return command.operation === NativeOperation.Capabilities && command.params.page === result.payload.page;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Capabilities]): SimulationDevice {
    context.connected();
    requireState(result.effect === Effect.None && result.basis === EvidenceBasis.Software);
    const capability = result.payload, current = context.input.device.value;
    this.validate(capability);
    const value = capability.verified ? context.known(capability.can_move, PhysicalBasis.BoardReported)
      : context.reported<boolean>(null, current.capabilities.UV, PhysicalBasis.BoardReported);
    return { ...current, device_state_version: context.version, capabilities: { ...current.capabilities, UV: value } };
  }
  private validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void {
    requireState(capability.next_page === -1 || capability.next_page > capability.page);
    const { min_position, max_position, min_speed, max_speed, max_delta } = capability;
    if (min_position !== null && max_position !== null) requireState(min_position <= max_position);
    if (min_speed !== null && max_speed !== null) requireState(min_speed <= max_speed);
    if (!capability.verified) return;
    requireState(capability.unit === CapabilityUnit.Step && min_position !== null && max_position !== null
      && max_delta !== null && max_delta > 0 && min_speed !== null && min_speed > 0 && max_speed !== null && max_speed > 0);
  }
}
class UvIdleHaltProjector extends TerminalProjector<NativeOperation.Halt> {
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Halt]): boolean {
    return command.operation === NativeOperation.Halt && command.params.target_id === 0 && command.params.state_version < result.payload.state_version;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Halt]): SimulationDevice {
    context.connected(); context.protocol(result.payload.state_version);
    const current = context.input.device.value;
    return { ...current, device_state_version: context.version, protocol_state_version: result.payload.state_version, mode: result.payload.mode,
      armed: context.known(false, PhysicalBasis.BoardReported),
      resources: { ...current.resources, UV: { ...current.resources.UV, stopped: context.known(true, PhysicalBasis.BoardReported) } } };
  }
}
const terminalProjectors: { readonly [O in TerminalOperation]: TerminalProjector<O> } = Object.freeze({
  [NativeOperation.Capabilities]: new UvCapabilityProjector(), [NativeOperation.Halt]: new UvIdleHaltProjector(),
});
function projectTerminal<O extends TerminalOperation>(operation: O, context: DeviceStateContext, result: TerminalMap[O]) { return terminalProjectors[operation].project(context, result); }
function matchesTerminal<O extends TerminalOperation>(operation: O, command: NativeCommandDescription, result: TerminalMap[O]) { return terminalProjectors[operation].matches(command, result); }
class TerminalStateProjector extends StateProjector<ObservationKind.Terminal> {
  override readonly resource = DeviceResource.Uv;
  override matches(command: NativeCommandDescription, { result }: StateMap[ObservationKind.Terminal]): boolean { return matchesTerminal(result.operation, command, result); }
  override project(context: DeviceStateContext, { result }: StateMap[ObservationKind.Terminal]): SimulationDevice { return projectTerminal(result.operation, context, result); }
}
const projectors: { readonly [K in StateKind]: StateProjector<K> } = Object.freeze({
  [ObservationKind.SystemState]: new SystemStateProjector(), [ObservationKind.ResourceState]: new UvStateProjector(),
  [ObservationKind.Terminal]: new TerminalStateProjector(),
});
function project<K extends StateKind>(kind: K, observation: StateMap[K], context: DeviceStateContext) { return projectors[kind].project(context, observation); }
function matches<K extends StateKind>(kind: K, command: NativeCommandDescription, observation: StateMap[K]): boolean { return projectors[kind].matches(command, observation); }
export function deviceStateCommandMatches(command: NativeCommandDescription, observation: DeviceStateObservation): boolean {
  return matches(observation.kind, command, observation);
}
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
