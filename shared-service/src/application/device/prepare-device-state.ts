import { ProbeRunState } from "../../../../contracts/src/device-results.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { CapabilityUnit, CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../../contracts/src/device-results.js";
import { Board, DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../../contracts/src/device.js";
import { DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceStateDraft, DeviceStateCapabilityResource, DeviceStateMotionResource, DeviceStateObservation, DeviceStatePositionResource, DeviceStatePreparation } from "../../../../contracts/src/device-state-commit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDevice, ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";

const validateDevice = createValidator(SimulationDeviceEntitySchema);
type Known<T> = Readonly<{ knowledge: StateCertainty.Known; value: T; basis: PhysicalBasis; evidence_ids: readonly string[];
  device_state_version: number; candidate: null; unknown_reason: null }>;
type Physical<T> = Known<T> | Readonly<{ knowledge: StateCertainty.Unknown; value: null; basis: null;
  evidence_ids: readonly string[]; device_state_version: number; unknown_reason: PhysicalUnknownReason;
  candidate: Readonly<{ value: T; basis: PhysicalBasis; evidence_ids: readonly string[]; device_state_version: number }> | null }>;
export class DeviceStatePreparationError extends Error {}
function requireState(condition: boolean): asserts condition { if (!condition) throw new DeviceStatePreparationError("Invalid current device observation."); }

export class DeviceStateContext {
  private constructor(readonly input: DeviceStatePreparation, readonly nextDeviceStateVersion: number) { Object.freeze(this); }
  static create(input: DeviceStatePreparation, versionSource: DeviceStatePreparation["device"]): DeviceStateContext {
    const { device, evidence: { fact } } = input;
    requireState(versionSource.version < Number.MAX_SAFE_INTEGER && versionSource.value.device_state_version < Number.MAX_SAFE_INTEGER);
    requireState(fact.originating_communication_generation === fact.observed_communication_generation);
    requireState(device.value.communication_generation === null || device.value.communication_generation === fact.observed_communication_generation);
    return new DeviceStateContext(input, versionSource.value.device_state_version + 1);
  }
  assertProtocolVersion(version: number): void { requireState(version >= (this.input.device.value.protocol_state_version ?? 0)); }
  assertConnected(): void { requireState(this.input.device.value.comm_state === CommunicationState.Synced && this.input.device.value.communication_generation !== null); }
  known<T>(value: T, basis: PhysicalBasis): Known<T> {
    return { knowledge: StateCertainty.Known, value, basis, evidence_ids: [this.input.evidence.event_id],
      device_state_version: this.nextDeviceStateVersion, candidate: null, unknown_reason: null };
  }
  reported<T extends NonNullable<unknown>>(value: T | null, previous: Physical<T>, basis: PhysicalBasis): Physical<T> {
    if (value !== null) return this.known(value, basis);
    return this.unknown(previous);
  }
  unknown<T>(previous: Physical<T>, reason = PhysicalUnknownReason.EvidenceInvalidated): Extract<Physical<T>, { knowledge: StateCertainty.Unknown }> {
    const candidate = previous.knowledge === StateCertainty.Known ? { value: previous.value, basis: previous.basis,
      evidence_ids: previous.evidence_ids, device_state_version: previous.device_state_version } : previous.candidate;
    return { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [this.input.evidence.event_id],
      device_state_version: this.nextDeviceStateVersion, candidate, unknown_reason: reason };
  }
}
type ObservationChanges = Partial<Omit<SimulationDevice, "device_state_version" | "device_mode" | "mock" | "hardware_verified">>;
type ProjectedResource = DeviceStateDraft["payload"]["resource"];
type StateKind = DeviceStateObservation["kind"];
type StateMap = { readonly [K in StateKind]: Extract<DeviceStateObservation, { kind: K }> };
abstract class StateProjector<K extends StateKind> {
  abstract resource(observation: StateMap[K]): ProjectedResource;
  abstract project(context: DeviceStateContext, observation: StateMap[K]): ObservationChanges;
  abstract matches(command: NativeCommandDescription, observation: StateMap[K], current: SimulationDevice): boolean;
}
class SystemStateProjector extends StateProjector<ObservationKind.SystemState> {
  override resource(): DeviceResource.System { return DeviceResource.System; }
  override matches(command: NativeCommandDescription): boolean { return command.operation === NativeOperation.State && command.params.resource === this.resource(); }
  override project(context: DeviceStateContext, { state }: StateMap[ObservationKind.SystemState]): ObservationChanges {
    context.assertProtocolVersion(state.state_version);
    requireState(state.comm_state === CommunicationState.Synced);
    return { protocol_state_version: state.state_version,
      communication_generation: context.input.evidence.fact.observed_communication_generation, comm_state: state.comm_state,
      mode: state.mode, armed: context.known(state.armed, PhysicalBasis.BoardReported) };
  }
}
abstract class PositionResourceProjector<P extends DeviceStatePositionResource> {
  abstract readonly resource: P;
  project(context: DeviceStateContext, state: StateMap[ObservationKind.ResourceState]["state"]): ObservationChanges {
    const current = context.input.device.value, previous = current.resources[this.resource];
    context.assertProtocolVersion(state.state_version); context.assertConnected();
    requireState(state.resource_version >= (previous.resource_version ?? 0));
    const pump: ResourcePhysicalState = { resource_version: state.resource_version,
      reference: context.reported<Exclude<ReferenceKind, ReferenceKind.Unknown>>(state.ref_kind === ReferenceKind.Unknown ? null : state.ref_kind, previous.reference, PhysicalBasis.BoardReported),
      position: context.reported<number>(state.estimated_steps, previous.position, PhysicalBasis.CommandDerived),
      board_position: context.reported<number>(state.board_source === CounterSource.Unknown ? null : state.board_steps, previous.board_position,
        state.board_source === CounterSource.Command ? PhysicalBasis.CommandDerived : PhysicalBasis.BoardReported),
      counter_source: state.board_source, stopped: this.stopped(context, state, previous) };
    return { protocol_state_version: state.state_version, resources: { ...current.resources, [this.resource]: pump } };
  }
  private stopped(context: DeviceStateContext, state: StateMap[ObservationKind.ResourceState]["state"], previous: ResourcePhysicalState): ResourcePhysicalState["stopped"] {
    if (state.busy) return context.known(false, PhysicalBasis.BoardReported);
    if (state.resource_version === previous.resource_version) return previous.stopped;
    return context.reported<boolean>(null, previous.stopped, PhysicalBasis.BoardReported);
  }
}
class SyringeResourceProjector extends PositionResourceProjector<DeviceResource.Syringe> { override readonly resource = DeviceResource.Syringe; }
class WaterResourceProjector extends PositionResourceProjector<DeviceResource.Water> { override readonly resource = DeviceResource.Water; }
class UvResourceProjector extends PositionResourceProjector<DeviceResource.Uv> { override readonly resource = DeviceResource.Uv; }
class XResourceProjector extends PositionResourceProjector<DeviceResource.X> { override readonly resource = DeviceResource.X; }
class YResourceProjector extends PositionResourceProjector<DeviceResource.Y> { override readonly resource = DeviceResource.Y; }
class ZResourceProjector extends PositionResourceProjector<DeviceResource.Z> { override readonly resource = DeviceResource.Z; }
class RackResourceProjector extends PositionResourceProjector<DeviceResource.Rack> { override readonly resource = DeviceResource.Rack; }
class CameraResourceProjector extends PositionResourceProjector<DeviceResource.Camera> { override readonly resource = DeviceResource.Camera; }
class ObservedValveProjector {
  project(context: DeviceStateContext, state: StateMap[ObservationKind.ResourceState]["state"]): ObservationChanges {
    context.assertConnected();
    context.assertProtocolVersion(state.state_version);
    const prior = context.input.device.value.liquid_path;
    requireState(state.resource_version >= (prior.valve.valve_version ?? 0));
    const output = !state.busy && state.fault_code === "NONE" ? state.output_us : null;
    const output_us = context.reported<number>(output, prior.valve.output_us, PhysicalBasis.BoardReported);
    const fields = { ...prior, version: prior.version + 1, skip_basis: null };
    const syringe_contents = prior.syringe_contents, valve_version = state.resource_version;
    if (syringe_contents.knowledge === StateCertainty.Unknown) return { liquid_path: { ...fields, syringe_contents,
      knowledge: StateCertainty.Unknown, valve: { valve_version, output_us } } };
    if (output_us.knowledge === StateCertainty.Unknown) return { liquid_path: { ...fields, syringe_contents,
      knowledge: StateCertainty.Unknown, valve: { valve_version, output_us } } };
    return { liquid_path: { ...fields, knowledge: StateCertainty.Known, syringe_contents, valve: { valve_version, output_us } } };
  }
}
const positionResources = Object.freeze({
  [DeviceResource.Valve]: new ObservedValveProjector(),
  [DeviceResource.Syringe]: new SyringeResourceProjector(), [DeviceResource.Water]: new WaterResourceProjector(), [DeviceResource.Uv]: new UvResourceProjector(),
  [DeviceResource.X]: new XResourceProjector(), [DeviceResource.Y]: new YResourceProjector(), [DeviceResource.Z]: new ZResourceProjector(), [DeviceResource.Rack]: new RackResourceProjector(), [DeviceResource.Camera]: new CameraResourceProjector(),
});
class ResourceStateProjector extends StateProjector<ObservationKind.ResourceState> {
  override resource(observation: StateMap[ObservationKind.ResourceState]): DeviceStatePositionResource | DeviceResource.Valve { return observation.resource; }
  override matches(command: NativeCommandDescription, observation: StateMap[ObservationKind.ResourceState]): boolean {
    return command.operation === NativeOperation.State && command.params.resource === observation.resource;
  }
  override project(context: DeviceStateContext, observation: StateMap[ObservationKind.ResourceState]): ObservationChanges {
    return positionResources[observation.resource].project(context, observation.state);
  }
}
type TerminalOperation = StateMap[ObservationKind.Terminal]["result"]["operation"];
type TerminalMap = { readonly [O in TerminalOperation]: Extract<StateMap[ObservationKind.Terminal]["result"], { operation: O }> };
abstract class TerminalProjector<O extends TerminalOperation> {
  abstract resource(result: TerminalMap[O]): ProjectedResource;
  abstract matches(command: NativeCommandDescription, result: TerminalMap[O], current: SimulationDevice): boolean;
  abstract project(context: DeviceStateContext, result: TerminalMap[O]): ObservationChanges;
}
function orderedLimits(min: number | null, max: number | null): boolean {
  return min === null || max === null || min <= max;
}
function positiveLimit(value: number | null): boolean {
  return value !== null && value > 0;
}
abstract class CapabilityProjector<P extends DeviceStateCapabilityResource> {
  abstract readonly resource: P;
  protected abstract validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void;
  project(context: DeviceStateContext, capability: TerminalMap[NativeOperation.Capabilities]["payload"]): ObservationChanges {
    const current = context.input.device.value;
    requireState(capability.next_page === -1 || capability.next_page > capability.page);
    this.validate(capability);
    const value = capability.verified ? context.known(capability.can_move, PhysicalBasis.BoardReported)
      : context.reported<boolean>(null, current.capabilities[this.resource], PhysicalBasis.BoardReported);
    const generation = current.communication_generation;
    const home = this.resource === DeviceResource.Z && generation !== null && (capability.can_home || current.z_home_capability)
      ? { z_home_capability: { generation, event_id: context.input.evidence.event_id, verified: capability.verified && capability.can_home } } : {};
    return { ...home, capabilities: { ...current.capabilities, [this.resource]: value } };
  }
}
abstract class MotionCapabilityProjector<P extends DeviceStateMotionResource> extends CapabilityProjector<P> {
  protected override validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void {
    const { min_position, max_position, min_speed, max_speed, max_delta } = capability;
    requireState(orderedLimits(min_position, max_position) && orderedLimits(min_speed, max_speed));
    if (!capability.verified) return;
    requireState(capability.unit === CapabilityUnit.Step && min_position !== null && max_position !== null
      && positiveLimit(max_delta) && positiveLimit(min_speed) && positiveLimit(max_speed));
  }
}
class SyringeCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Syringe> { override readonly resource = DeviceResource.Syringe; }
class WaterCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Water> { override readonly resource = DeviceResource.Water; }
class UvCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Uv> { override readonly resource = DeviceResource.Uv; }
class XCapabilityProjector extends MotionCapabilityProjector<DeviceResource.X> { override readonly resource = DeviceResource.X; }
class YCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Y> { override readonly resource = DeviceResource.Y; }
class ZCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Z> { override readonly resource = DeviceResource.Z; }
class RackCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Rack> { override readonly resource = DeviceResource.Rack; }
class CameraCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Camera> { override readonly resource = DeviceResource.Camera; }
class PlatformCapabilityProjector extends MotionCapabilityProjector<DeviceResource.Platform> { override readonly resource = DeviceResource.Platform; }
class ValveCapabilityProjector extends CapabilityProjector<DeviceResource.Valve> {
  override readonly resource = DeviceResource.Valve;
  protected override validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void {
    const { min_position, max_position } = capability;
    requireState(min_position === null || min_position >= 0); requireState(max_position === null || max_position >= 0);
    requireState(orderedLimits(min_position, max_position));
    requireState(capability.max_delta === null && capability.min_speed === null && capability.max_speed === null);
    if (!capability.verified) return;
    requireState(capability.unit === CapabilityUnit.Us && min_position !== null && max_position !== null);
  }
}
class ParSyringeWaterCapabilityProjector extends CapabilityProjector<DeviceResource.ParSyringeWater> {
  override readonly resource = DeviceResource.ParSyringeWater;
  protected override validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void {
    requireState(capability.unit === CapabilityUnit.None && capability.min_position === null && capability.max_position === null
      && capability.max_delta === null && capability.min_speed === null && capability.max_speed === null);
  }
}
class ParMoveWaterCapabilityProjector extends CapabilityProjector<DeviceResource.ParMoveWater> {
  override readonly resource = DeviceResource.ParMoveWater;
  protected override validate(capability: TerminalMap[NativeOperation.Capabilities]["payload"]): void {
    requireState(capability.unit === CapabilityUnit.None && capability.min_position === null && capability.max_position === null
      && capability.max_delta === null && capability.min_speed === null && capability.max_speed === null);
  }
}
const capabilityProjectors: { readonly [P in DeviceStateCapabilityResource]: CapabilityProjector<P> } = Object.freeze({
  [DeviceResource.Syringe]: new SyringeCapabilityProjector(), [DeviceResource.Water]: new WaterCapabilityProjector(), [DeviceResource.Uv]: new UvCapabilityProjector(),
  [DeviceResource.X]: new XCapabilityProjector(), [DeviceResource.Y]: new YCapabilityProjector(), [DeviceResource.Z]: new ZCapabilityProjector(), [DeviceResource.Rack]: new RackCapabilityProjector(), [DeviceResource.Camera]: new CameraCapabilityProjector(),
  [DeviceResource.Platform]: new PlatformCapabilityProjector(), [DeviceResource.Valve]: new ValveCapabilityProjector(),
  [DeviceResource.ParSyringeWater]: new ParSyringeWaterCapabilityProjector(), [DeviceResource.ParMoveWater]: new ParMoveWaterCapabilityProjector(),
});
class CapabilitiesProjector extends TerminalProjector<NativeOperation.Capabilities> {
  override resource(result: TerminalMap[NativeOperation.Capabilities]): DeviceStateCapabilityResource { return result.payload.resource; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Capabilities]): boolean {
    return command.operation === NativeOperation.Capabilities && command.params.page === result.payload.page;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Capabilities]): ObservationChanges {
    context.assertConnected();
    requireState(result.effect === Effect.None && result.basis === EvidenceBasis.Software);
    return capabilityProjectors[result.payload.resource].project(context, result.payload);
  }
}
class SyringeReferenceProjector extends TerminalProjector<NativeOperation.Reference> {
  override resource(): DeviceResource.Syringe { return DeviceResource.Syringe; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Reference], current: SimulationDevice) {
    return command.operation === NativeOperation.Reference && command.params.resource === DeviceResource.Syringe
      && command.params.resource_version === current.resources.SYRINGE.resource_version && result.payload.resource_version === command.params.resource_version + 1
      && result.payload.reference_steps === command.params.position_steps;
  }
  override project(context: DeviceStateContext, { payload }: TerminalMap[NativeOperation.Reference]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, pump = current.resources.SYRINGE;
    requireState(current.mode === MotionMode.Unarmed && current.armed.value === false && pump.stopped.value === true && current.unresolved_effects.length === 0);
    return { resources: { ...current.resources, SYRINGE: { ...pump,
      resource_version: payload.resource_version, position: context.known(payload.reference_steps, PhysicalBasis.OperatorDeclared),
      reference: context.known(payload.ref_kind, PhysicalBasis.OperatorDeclared) } } };
  }
}
class BoardEnableProjector extends TerminalProjector<NativeOperation.Enable> {
  override resource(): DeviceResource.System { return DeviceResource.System; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Enable], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.Enable && command.params.board === result.payload.board && current.protocol_state_version !== null
      && result.payload.state_version > current.protocol_state_version;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Enable]): ObservationChanges {
    const current = context.input.device.value, generation = current.communication_generation;
    context.assertConnected();
    requireState(generation !== null && current.mode === MotionMode.Unarmed && current.armed.value === false
      && (result.basis === EvidenceBasis.Software || result.basis === EvidenceBasis.Board));
    return { protocol_state_version: result.payload.state_version,
      board_enables: { ...current.board_enables, [result.payload.board]: { generation, event_id: context.input.evidence.event_id } } };
  }
}
class DisarmStateProjector extends TerminalProjector<NativeOperation.Disarm> {
  override resource(): DeviceResource.System { return DeviceResource.System; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Disarm], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.Disarm && command.params.state_version === current.protocol_state_version
      && result.payload.state_version > command.params.state_version;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Disarm]): ObservationChanges {
    context.assertConnected(); const current = context.input.device.value;
    requireState(current.mode === MotionMode.Idle && current.armed.value === true);
    return { protocol_state_version: result.payload.state_version,
      mode: result.payload.mode, armed: context.known(false, PhysicalBasis.CommandDerived) };
  }
}
class HomeStateProjector extends TerminalProjector<NativeOperation.Home> {
  override resource(): DeviceResource.Z { return DeviceResource.Z; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Home], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.Home && command.params.group === DeviceResource.Z && current.platform_version !== null
      && result.payload.platform_version > current.platform_version && current.z_home_capability?.generation === current.communication_generation
      && current.z_home_capability?.verified === true;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Home]): ObservationChanges {
    context.assertConnected(); const current = context.input.device.value, z = current.resources.Z;
    requireState(current.mode === MotionMode.Idle && current.armed.value === true
      && (result.basis === EvidenceBasis.Board || current.mock && result.basis === EvidenceBasis.Software));
    const basis = result.basis === EvidenceBasis.Board ? PhysicalBasis.BoardReported : PhysicalBasis.SimulationDeclared;
    return { platform_version: result.payload.platform_version,
      resources: { ...current.resources, Z: { ...z, resource_version: null, position: context.known(result.payload.z_est, PhysicalBasis.CommandDerived),
        reference: context.known(result.payload.z_ref, basis), board_position: context.unknown<number>(z.board_position),
        counter_source: CounterSource.Unknown, stopped: context.known(true, basis) } } };
  }
}
class ArmStateProjector extends TerminalProjector<NativeOperation.Arm> {
  override resource(): DeviceResource.System { return DeviceResource.System; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Arm], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.Arm && command.params.state_version === current.protocol_state_version
      && result.payload.state_version > command.params.state_version;
  }
  override project(context: DeviceStateContext, { payload }: TerminalMap[NativeOperation.Arm]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value;
    requireState(current.mode === MotionMode.Unarmed && current.armed.knowledge === StateCertainty.Known && current.armed.value === false
      && current.protocol_state_version !== null && payload.state_version > current.protocol_state_version && current.unresolved_effects.length === 0);
    return { protocol_state_version: payload.state_version, mode: payload.mode,
      armed: context.known(true, PhysicalBasis.CommandDerived) };
  }
}
class FieldProbeProjector extends TerminalProjector<NativeOperation.Probe> {
  override resource(): DeviceResource.System { return DeviceResource.System; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Probe], device: SimulationDevice): boolean {
    return command.operation === NativeOperation.Probe && command.params.board === result.payload.board
      && (!device.mock || result.payload.board === Board.B1 || result.payload.count4 !== null);
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Probe]): ObservationChanges {
    const p = result.payload, current = context.input.device.value;
    requireState(result.result_code === TerminalCode.Ok && p.run_state === ProbeRunState.Idle && p.counter_source === CounterSource.Command
      && [p.count0, p.count1, p.count2, p.count3].every(v => v !== null) && (p.board === Board.B2 || p.count4 === null));
    const resources = { ...current.resources };
    const axes = p.board === Board.B1 ? [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const
      : [DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Rack, DeviceResource.Camera] as const;
    for (const axis of axes) {
      if (!current.mock || current.capabilities[axis].value === true) resources[axis] = { ...resources[axis], stopped: context.known(true, PhysicalBasis.BoardReported) };
    }
    return { resources };
  }
}
class PlatformStateProjector extends TerminalProjector<NativeOperation.State> {
  override resource(): DeviceResource.Platform { return DeviceResource.Platform; }
  override matches(command: NativeCommandDescription): boolean {
    return command.operation === NativeOperation.State && command.params.resource === DeviceResource.Platform;
  }
  override project(context: DeviceStateContext, { payload }: TerminalMap[NativeOperation.State]): ObservationChanges {
    context.assertConnected(); context.assertProtocolVersion(payload.state_version);
    const current = context.input.device.value;
    requireState(payload.platform_version >= (current.platform_version ?? 0));
    const changed = payload.platform_version !== current.platform_version;
    return { protocol_state_version: payload.state_version, platform_version: payload.platform_version,
      resources: { ...current.resources,
        X: this.axis(context, DeviceResource.X, payload.x_ref, payload.x_est, changed),
        Y: this.axis(context, DeviceResource.Y, payload.y_ref, payload.y_est, changed),
        Z: { ...this.axis(context, DeviceResource.Z, payload.z_ref, payload.z_est, changed),
          ...(current.mock && payload.z_stopped !== undefined && { stopped: context.known(payload.z_stopped, PhysicalBasis.SimulationDeclared) }) } } };
  }
  private axis(context: DeviceStateContext, resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z,
    reference: ReferenceKind, position: number | null, changed: boolean): ResourcePhysicalState {
    const previous = context.input.device.value.resources[resource];
    return { ...previous,
      reference: context.reported<Exclude<ReferenceKind, ReferenceKind.Unknown>>(reference === ReferenceKind.Unknown ? null : reference, previous.reference, PhysicalBasis.BoardReported),
      position: context.reported<number>(position, previous.position, PhysicalBasis.CommandDerived),
      ...(changed ? { resource_version: null, board_position: context.unknown<number>(previous.board_position),
        counter_source: CounterSource.Unknown, stopped: context.unknown<boolean>(previous.stopped) } : {}) };
  }
}
class UvIdleHaltProjector extends TerminalProjector<NativeOperation.Halt> {
  override resource(): DeviceResource.Uv { return DeviceResource.Uv; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Halt]): boolean {
    return command.operation === NativeOperation.Halt && command.params.target_id === 0 && command.params.state_version < result.payload.state_version;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Halt]): ObservationChanges {
    context.assertConnected(); context.assertProtocolVersion(result.payload.state_version);
    const current = context.input.device.value;
    return { protocol_state_version: result.payload.state_version, mode: result.payload.mode,
      armed: context.known(false, PhysicalBasis.BoardReported), ...(current.board_enables && { board_enables: {} }),
      resources: { ...current.resources, UV: { ...current.resources.UV, stopped: context.known(true, PhysicalBasis.BoardReported) } } };
  }
}
class ValveOutputProjector extends TerminalProjector<NativeOperation.Valve> {
  override resource(): DeviceResource.Valve { return DeviceResource.Valve; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.Valve]): boolean {
    return command.operation === NativeOperation.Valve && command.params.pulse_width_us === result.payload.applied_us
      && command.params.valve_version < result.payload.valve_version && command.params.settle_ms <= result.payload.settle_elapsed_ms;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.Valve]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, previous = current.liquid_path, contents = previous.syringe_contents;
    requireState(previous.version < Number.MAX_SAFE_INTEGER && result.payload.valve_version > (previous.valve.valve_version ?? 0));
    const valve = { valve_version: result.payload.valve_version, output_us: context.known(result.payload.applied_us, PhysicalBasis.CommandDerived) };
    const fields = { ...previous, version: previous.version + 1, valve, skip_basis: null,
      invalidated_by: { operation_id: context.input.evidence.fact.operation_id, event_id: context.input.evidence.event_id,
        reason: LiquidPathInvalidationReason.ExternalOperation },
      evidence_ids: [...new Set([...previous.evidence_ids, context.input.evidence.event_id])] };
    const liquid_path = contents.knowledge === StateCertainty.Known
      ? { ...fields, knowledge: StateCertainty.Known, syringe_contents: contents } as const
      : { ...fields, knowledge: StateCertainty.Unknown, syringe_contents: contents } as const;
    return { liquid_path };
  }
}
class SyringeMotionProjector extends TerminalProjector<NativeOperation.PumpMove> {
  override resource(): DeviceResource.Syringe { return DeviceResource.Syringe; }
  override matches(command: NativeCommandDescription, result: TerminalMap[NativeOperation.PumpMove], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.PumpMove && command.params.pump === DeviceResource.Syringe
      && command.params.delta_steps === result.payload.requested_steps && command.params.pump_version === current.resources.SYRINGE.resource_version
      && command.params.valve_version === current.liquid_path.valve.valve_version && current.liquid_path.valve.output_us.knowledge === StateCertainty.Known
      && result.payload.resource_version > command.params.pump_version;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.PumpMove]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, previous = current.resources.SYRINGE;
    const delta = result.payload.requested_steps;
    requireState(result.payload.resource_version > (previous.resource_version ?? 0));
    const unknown = motionUnknown(result, delta === 0, result.payload.sent_steps === delta && result.payload.board_delta === delta);
    const reason = PhysicalUnknownReason.OperationUnknown;
    const boardBasis = result.basis === EvidenceBasis.Board && previous.counter_source === CounterSource.Encoder ? PhysicalBasis.BoardReported : PhysicalBasis.CommandDerived;
    const pump: ResourcePhysicalState = { ...previous, resource_version: result.payload.resource_version,
      reference: unknown ? context.unknown<Exclude<ReferenceKind, ReferenceKind.Unknown>>(previous.reference, reason) : previous.reference,
      position: unknown ? context.unknown<number>(previous.position, reason) : this.moved(context, previous.position, delta, PhysicalBasis.CommandDerived),
      board_position: unknown ? context.unknown<number>(previous.board_position, reason) : this.moved(context, previous.board_position, delta, boardBasis),
      stopped: unknown ? context.unknown<boolean>(previous.stopped, reason) : context.known(true, PhysicalBasis.CommandDerived) };
    return { resources: { ...current.resources, SYRINGE: pump },
      liquid_path: this.liquid(context, delta, unknown), ...(unknown ? motionFault(context) : {}) };
  }
  private moved(context: DeviceStateContext, previous: ResourcePhysicalState["position"], delta: number, basis: PhysicalBasis): ResourcePhysicalState["position"] {
    return context.reported<number>(previous.knowledge === StateCertainty.Known ? previous.value + delta : null, previous, basis);
  }
  private liquid(context: DeviceStateContext, delta: number, unknown: boolean): SimulationDevice["liquid_path"] {
    const previous = context.input.device.value.liquid_path;
    if (!unknown && delta === 0) return previous;
    requireState(previous.version < Number.MAX_SAFE_INTEGER);
    return { ...previous, version: previous.version + 1, knowledge: StateCertainty.Unknown,
      syringe_contents: context.unknown<NonNullable<SimulationDevice["liquid_path"]["syringe_contents"]["value"]>>(previous.syringe_contents, unknown ? PhysicalUnknownReason.OperationUnknown : PhysicalUnknownReason.EvidenceInvalidated),
      skip_basis: null, invalidated_by: { operation_id: context.input.evidence.fact.operation_id, event_id: context.input.evidence.event_id,
        reason: unknown ? LiquidPathInvalidationReason.OperationUnknown : LiquidPathInvalidationReason.ExternalOperation },
      evidence_ids: [...new Set([...previous.evidence_ids, context.input.evidence.event_id])] };
  }
}
function motionUnknown(result: TerminalMap[NativeOperation.MoveXy | NativeOperation.MoveZ | NativeOperation.RackMove | NativeOperation.PumpMove], zero: boolean, complete: boolean): boolean {
  const unknown = result.result_code === TerminalCode.Unknown;
  if (unknown) requireState(result.effect === Effect.Unknown);
  else requireState((result.basis === EvidenceBasis.Software || result.basis === EvidenceBasis.Board)
    && result.effect === (zero ? Effect.None : Effect.Full) && complete);
  return unknown;
}
function movedPosition(context: DeviceStateContext, resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Z | DeviceResource.Rack,
  resource_version: number | null, delta: number, unknown: boolean, basis: EvidenceBasis): ResourcePhysicalState {
  const previous = context.input.device.value.resources[resource], reason = PhysicalUnknownReason.OperationUnknown;
  const moved = (physical: ResourcePhysicalState["position"], source: PhysicalBasis) => unknown ? context.unknown<number>(physical, reason)
    : context.reported<number>(physical.knowledge === StateCertainty.Known ? physical.value + delta : null, physical, source);
  return { ...previous, resource_version,
    reference: unknown ? context.unknown<Exclude<ReferenceKind, ReferenceKind.Unknown>>(previous.reference, reason) : previous.reference,
    position: moved(previous.position, PhysicalBasis.CommandDerived),
    board_position: moved(previous.board_position, basis === EvidenceBasis.Board && previous.counter_source === CounterSource.Encoder
      ? PhysicalBasis.BoardReported : PhysicalBasis.CommandDerived),
    counter_source: unknown ? CounterSource.Unknown : previous.counter_source,
    stopped: unknown ? context.unknown<boolean>(previous.stopped, reason) : context.known(true, PhysicalBasis.CommandDerived) };
}
function motionFault(context: DeviceStateContext): Pick<SimulationDevice, "mode" | "armed" | "unresolved_effects"> {
  return { mode: MotionMode.Fault, armed: context.known(false, PhysicalBasis.CommandDerived),
    unresolved_effects: [...new Set([...context.input.device.value.unresolved_effects, context.input.evidence.fact.operation_id])] };
}
class XyMotionProjector extends TerminalProjector<NativeOperation.MoveXy> {
  override resource(): DeviceResource.Platform { return DeviceResource.Platform; }
  override matches(command: NativeCommandDescription, { payload }: TerminalMap[NativeOperation.MoveXy], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.MoveXy && command.params.platform_version === current.platform_version
      && payload.platform_version > command.params.platform_version && command.params.dx === payload.dx_requested && command.params.dy === payload.dy_requested;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.MoveXy]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, payload = result.payload, dx = payload.dx_requested, dy = payload.dy_requested;
    requireState(current.platform_version !== null && payload.platform_version > current.platform_version);
    const unknown = motionUnknown(result, dx === 0 && dy === 0,
      payload.dx_sent === dx && payload.dy_sent === dy && payload.xl_board_delta === dx && payload.xr_board_delta === dx && payload.y_board_delta === dy);
    return { platform_version: payload.platform_version,
      resources: { ...current.resources, X: movedPosition(context, DeviceResource.X, null, dx, unknown, result.basis),
        Y: movedPosition(context, DeviceResource.Y, null, dy, unknown, result.basis) }, ...(unknown ? motionFault(context) : {}) };
  }
}
class ZMotionProjector extends TerminalProjector<NativeOperation.MoveZ> {
  override resource(): DeviceResource.Z { return DeviceResource.Z; }
  override matches(command: NativeCommandDescription, { payload }: TerminalMap[NativeOperation.MoveZ], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.MoveZ && command.params.z_version === current.resources.Z.resource_version
      && payload.resource_version > command.params.z_version && command.params.dz === payload.requested_steps;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.MoveZ]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, payload = result.payload, delta = payload.requested_steps;
    requireState(payload.resource_version > (current.resources.Z.resource_version ?? 0));
    const unknown = motionUnknown(result, delta === 0, payload.sent_steps === delta && payload.board_delta === delta);
    return { platform_version: null,
      resources: { ...current.resources, Z: movedPosition(context, DeviceResource.Z, payload.resource_version, delta, unknown, result.basis) },
      ...(unknown ? motionFault(context) : {}) };
  }
}
class RackMotionProjector extends TerminalProjector<NativeOperation.RackMove> {
  override resource(): DeviceResource.Rack { return DeviceResource.Rack; }
  override matches(command: NativeCommandDescription, { payload }: TerminalMap[NativeOperation.RackMove], current: SimulationDevice): boolean {
    return command.operation === NativeOperation.RackMove && command.params.rack_version === current.resources.RACK.resource_version
      && payload.resource_version > command.params.rack_version && command.params.delta_steps === payload.requested_steps;
  }
  override project(context: DeviceStateContext, result: TerminalMap[NativeOperation.RackMove]): ObservationChanges {
    context.assertConnected();
    const current = context.input.device.value, payload = result.payload, delta = payload.requested_steps;
    requireState(payload.resource_version > (current.resources.RACK.resource_version ?? 0));
    const unknown = motionUnknown(result, delta === 0, payload.sent_steps === delta && payload.board_delta === delta);
    return { resources: { ...current.resources, RACK: movedPosition(context, DeviceResource.Rack, payload.resource_version, delta, unknown, result.basis) },
      ...(unknown ? motionFault(context) : {}) };
  }
}
const terminalProjectors: { readonly [O in TerminalOperation]: TerminalProjector<O> } = Object.freeze({
  [NativeOperation.Enable]: new BoardEnableProjector(), [NativeOperation.Disarm]: new DisarmStateProjector(), [NativeOperation.Home]: new HomeStateProjector(),
  [NativeOperation.Arm]: new ArmStateProjector(), [NativeOperation.Reference]: new SyringeReferenceProjector(),
  [NativeOperation.MoveXy]: new XyMotionProjector(), [NativeOperation.MoveZ]: new ZMotionProjector(), [NativeOperation.RackMove]: new RackMotionProjector(),
  [NativeOperation.Probe]: new FieldProbeProjector(), [NativeOperation.State]: new PlatformStateProjector(), [NativeOperation.Capabilities]: new CapabilitiesProjector(), [NativeOperation.Halt]: new UvIdleHaltProjector(), [NativeOperation.Valve]: new ValveOutputProjector(), [NativeOperation.PumpMove]: new SyringeMotionProjector(),
});
function terminalResource<O extends TerminalOperation>(operation: O, result: TerminalMap[O]): ProjectedResource { return terminalProjectors[operation].resource(result); }
function projectTerminal<O extends TerminalOperation>(operation: O, context: DeviceStateContext, result: TerminalMap[O]) { return terminalProjectors[operation].project(context, result); }
function matchesTerminal<O extends TerminalOperation>(operation: O, command: NativeCommandDescription, result: TerminalMap[O], current: SimulationDevice) { return terminalProjectors[operation].matches(command, result, current); }
class TerminalStateProjector extends StateProjector<ObservationKind.Terminal> {
  override resource({ result }: StateMap[ObservationKind.Terminal]): ProjectedResource { return terminalResource(result.operation, result); }
  override matches(command: NativeCommandDescription, { result }: StateMap[ObservationKind.Terminal], current: SimulationDevice): boolean { return matchesTerminal(result.operation, command, result, current); }
  override project(context: DeviceStateContext, { result }: StateMap[ObservationKind.Terminal]): ObservationChanges { return projectTerminal(result.operation, context, result); }
}
const projectors: { readonly [K in StateKind]: StateProjector<K> } = Object.freeze({
  [ObservationKind.SystemState]: new SystemStateProjector(), [ObservationKind.ResourceState]: new ResourceStateProjector(),
  [ObservationKind.Terminal]: new TerminalStateProjector(),
});
function project<K extends StateKind>(kind: K, observation: StateMap[K], context: DeviceStateContext) { return projectors[kind].project(context, observation); }
function resource<K extends StateKind>(kind: K, observation: StateMap[K]): ProjectedResource { return projectors[kind].resource(observation); }
function matches<K extends StateKind>(kind: K, command: NativeCommandDescription, observation: StateMap[K], current: SimulationDevice): boolean { return projectors[kind].matches(command, observation, current); }
export function deviceStateCommandMatches(command: NativeCommandDescription, observation: DeviceStateObservation, current: SimulationDevice): boolean {
  return matches(observation.kind, command, observation, current);
}
export function observedDeviceState(input: DeviceStatePreparation, versionSource = input.device) {
  const context = DeviceStateContext.create(input, versionSource), fact = input.evidence.fact;
  const changes = { ...project(fact.observation.kind, fact.observation, context), device_state_version: context.nextDeviceStateVersion };
  return { changes, resource: resource(fact.observation.kind, fact.observation) };
}
export function prepareDeviceStateCommit(input: DeviceStatePreparation, operation = DeviceStateOperation.Observe, projectObservation = observedDeviceState): DeviceStateDraft {
  const fixed = immutableCopy(input), { commit_id, device, evidence } = fixed, { fact } = evidence;
  const { resource, changes } = projectObservation(fixed);
  const replacement = { ...device, version: device.version + 1, value: { ...device.value, ...changes } };
  requireState(validateDevice(replacement).valid);
  const payload = operation === DeviceStateOperation.Reconnect || operation === DeviceStateOperation.ReconciliationConnect
    ? { operation, resource: DeviceResource.System as const, mock: false as const }
    : operation === DeviceStateOperation.ConfirmPumpStop
      ? { operation, resource: DeviceResource.System as const, mock: device.value.mock }
      : { operation, resource, mock: device.value.mock };
  return { event_type: JournalEventType.DeviceStateCommitted, commit_id,
    correlation: { operation_id: fact.operation_id, communication_generation: fact.observed_communication_generation, pico_request_id: fact.pico_request_id },
    payload: { ...payload,
      service_instance_id: fact.originating_service_instance_id, communication_generation: fact.observed_communication_generation },
    input_event_ids: [evidence.event_id], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement }] };
}
