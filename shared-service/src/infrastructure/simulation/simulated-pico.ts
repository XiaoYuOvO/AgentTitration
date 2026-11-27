export enum PicoMessageKind {
  Write = "write",
  Bytes = "bytes",
  Written = "written",
}
import { CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, OperationPhase, ReferenceKind, ResultPresence, StopState, TerminalCode } from "../../../../contracts/src/device-results.js";
import { Board, NativeOperation, DeviceResource, SyncOperation } from "../../../../contracts/src/device.js";
import { ProbeRunState } from "../../../../contracts/src/device-results.js";
import { FrameParseError, FrameParseKind, FrameKind } from "../../ports/device.js";
import { At1EventCode, At1RegistrationCode } from "../device/at1-error-codes.js";
import { ParameterError } from "../device/native-command.js";
import type { NativeCommandDescription, NativeCommandOf, Pump } from "../../../../contracts/src/device.js";
import type { WireFrame } from "../../ports/device.js";
import { FrameDecoder, encodeFrame } from "../device/framing.js";
import { createNativeCommandRegistry } from "../device/parallel-command.js";
import { decodeSync } from "../device/parameter-commands.js";
import { simulatedCapabilityPage, simulatedPumpLimits, simulatedPositionLimits } from "./simulated-capabilities.js";
import type { SimulatedPositionResource } from "./simulated-capabilities.js";
import { PicoFaultCode, SimulatedPumpUnit, SimulatedParallelPumpUnit, SimulatedValveUnit, SimulatedZUnit, SimulatedXyUnit, SimulatedRackUnit } from "./simulated-pico-unit.js";
import type { AxisMotionState, ValveState, PlatformMotionState, RegisteredRequest, SimulatedPicoUnit } from "./simulated-pico-unit.js";

export enum PicoRejectionReason {
  Busy = "BUSY",
  InvalidState = "INVALID_STATE",
  VersionMismatch = "VERSION_MISMATCH",
  OutOfRange = "OUT_OF_RANGE",
  NotArmed = "NOT_ARMED",
  ReferenceRequired = "REFERENCE_REQUIRED",
  TargetMismatch = "TARGET_MISMATCH",
  StaleState = "STALE_STATE",
  ResultExpired = "RESULT_EXPIRED",
  HaltIntervened = "HALT_INTERVENED",
}
export enum PicoProtocolReason {
  IdConflict = "ID_CONFLICT",
  SequenceGap = "SEQUENCE_GAP",
  HeartbeatTimeout = "HEARTBEAT_TIMEOUT",
}
export enum PicoEventReason {
  NeedSync = "NEED_SYNC",
  StaleId = "STALE_ID",
}
export enum PicoResultReason {
  None = "NONE",
}
type PicoProtocolErrorReason = FrameParseError | ParameterError.BadArgument | PicoProtocolReason;
type PicoErrorEventReason = PicoProtocolErrorReason | PicoEventReason;
type PicoResultCode = TerminalCode.Ok | TerminalCode.Rejected | TerminalCode.Unknown | TerminalCode.Aborted | TerminalCode.Failed;
type PicoSendCode = TerminalCode.Ok | At1RegistrationCode.Registered | At1EventCode.Error;

function abortResultHead(upgraded: boolean, original: NonNullable<RegisteredRequest["pumpTerminal"]>) {
  if (upgraded) return { code: TerminalCode.Failed, fields: [PicoRejectionReason.HaltIntervened, Effect.Partial, EvidenceBasis.Board] } as const;
  if (original.code === TerminalCode.Unknown) return { code: TerminalCode.Unknown, fields: [original.reason, Effect.Unknown, EvidenceBasis.Unknown] } as const;
  return { code: TerminalCode.Ok, fields: [PicoResultReason.None, Effect.Full, EvidenceBasis.Board] } as const;
}

export const SIMULATED_PICO_LIMITS = { frame: 4096, rx: 8192, tx_frames: 64, tx_bytes: 32768, budget: 512, pending: 32 } as const;
export type PicoWrite = Readonly<{ kind: PicoMessageKind.Write; id: number; bytes: Uint8Array }>;
export type PicoReply = Readonly<{ kind: PicoMessageKind.Bytes; bytes: Uint8Array }> | Readonly<{ kind: PicoMessageKind.Written; id: number; bytes_written: number }>;
type AbortTransaction = Readonly<{ request: RegisteredRequest; target: SimulatedPumpUnit; confirmed_at: number }>;
type HaltTransaction = { request: RegisteredRequest; target: SimulatedPumpUnit | null; upgraded: AbortTransaction | null;
  b1_at: number; b2_at: number; b1: StopState.Sent | StopState.Confirmed };
const MAX_REQUEST_ID = 2_147_483_647;
const platformResources = Object.freeze({ [DeviceResource.X]: true, [DeviceResource.Y]: true, [DeviceResource.Z]: true });
function supportsPosition(resource: string, context: PicoContext): resource is SimulatedPositionResource {
  return Object.hasOwn(context.positions, resource);
}

type SimulatedOperation = NativeOperation.Probe | NativeOperation.Home | NativeOperation.Ping | NativeOperation.State | NativeOperation.Result | NativeOperation.Abort | NativeOperation.Reference
  | NativeOperation.Enable | NativeOperation.Arm | NativeOperation.Disarm | NativeOperation.PumpMove | NativeOperation.Capabilities | NativeOperation.Halt | NativeOperation.Recover | NativeOperation.Valve | NativeOperation.Parallel | NativeOperation.MoveZ | NativeOperation.MoveXy | NativeOperation.RackMove;
type SimulatedCommand<O extends SimulatedOperation> = { [P in O]: NativeCommandOf<P> }[O];
type SimulatedStateResource = DeviceResource.System | DeviceResource.Platform | SimulatedPositionResource | DeviceResource.Valve;

abstract class PicoStateHandler<R extends SimulatedStateResource> {
  abstract handle(resource: R, request: RegisteredRequest, context: PicoContext, now: number): void;
}
class SystemStateHandler extends PicoStateHandler<DeviceResource.System> {
  override handle(_resource: DeviceResource.System, request: RegisteredRequest, context: PicoContext, now: number): void {
    context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, context.version, context.mode,
      Number(context.armed), CommunicationState.Synced, context.lastReceived, ...context.executionFields(),
      Math.max(0, Math.ceil(context.heartbeat - now)), context.fault].join(","));
  }
}
function positionState(resource: SimulatedPositionResource, request: RegisteredRequest, context: PicoContext, now: number): void {
  const pump = context.positions[resource];
  context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, context.version, pump.version, pump.reference,
    pump.position ?? "?", pump.counter ?? "?", CounterSource.Command, "?", Number(context.active?.busy(resource) ?? false),
    Math.max(0, Math.floor(now - pump.updated_at)), context.fault].join(","));
}
class SyringeStateHandler extends PicoStateHandler<DeviceResource.Syringe> {
  override handle(resource: DeviceResource.Syringe, request: RegisteredRequest, context: PicoContext, now: number): void {
    positionState(resource, request, context, now);
  }
}
class WaterStateHandler extends PicoStateHandler<DeviceResource.Water> {
  override handle(resource: DeviceResource.Water, request: RegisteredRequest, context: PicoContext, now: number): void {
    positionState(resource, request, context, now);
  }
}
class UvStateHandler extends PicoStateHandler<DeviceResource.Uv> {
  override handle(resource: DeviceResource.Uv, request: RegisteredRequest, context: PicoContext, now: number): void {
    positionState(resource, request, context, now);
  }
}
class XStateHandler extends PicoStateHandler<DeviceResource.X> {
  override handle(resource: DeviceResource.X, request: RegisteredRequest, context: PicoContext, now: number): void { positionState(resource, request, context, now); }
}
class YStateHandler extends PicoStateHandler<DeviceResource.Y> {
  override handle(resource: DeviceResource.Y, request: RegisteredRequest, context: PicoContext, now: number): void { positionState(resource, request, context, now); }
}
class PlatformStateHandler extends PicoStateHandler<DeviceResource.Platform> {
  override handle(_resource: DeviceResource.Platform, request: RegisteredRequest, context: PicoContext): void {
    const { x, y } = context.platform, z = context.z;
    context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, context.version, context.platform.version,
      x.reference, x.position ?? "?", y.reference, y.position ?? "?", z.reference, z.position ?? "?", Number(context.zSafe()),
      Number(!context.active?.busy(DeviceResource.Z) && !context.activeControl())].join(","));
  }
}
class ZStateHandler extends PicoStateHandler<DeviceResource.Z> {
  override handle(resource: DeviceResource.Z, request: RegisteredRequest, context: PicoContext, now: number): void {
    positionState(resource, request, context, now);
  }
}
class RackStateHandler extends PicoStateHandler<DeviceResource.Rack> {
  override handle(resource: DeviceResource.Rack, request: RegisteredRequest, context: PicoContext, now: number): void { positionState(resource, request, context, now); }
}
class ValveStateHandler extends PicoStateHandler<DeviceResource.Valve> {
  override handle(resource: DeviceResource.Valve, request: RegisteredRequest, context: PicoContext, now: number): void {
    const valve = context.valve;
    context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, context.version, valve.version,
      ReferenceKind.None, "?", "?", CounterSource.Unknown, valve.output_us ?? "?", Number(context.active?.busy(resource) ?? false),
      Math.max(0, Math.floor(now - valve.updated_at)), context.fault].join(","));
  }
}
const stateHandlers: { readonly [R in SimulatedStateResource]: PicoStateHandler<R> } = Object.freeze({
  [DeviceResource.System]: new SystemStateHandler(), [DeviceResource.Platform]: new PlatformStateHandler(),
  [DeviceResource.X]: new XStateHandler(), [DeviceResource.Y]: new YStateHandler(), [DeviceResource.Rack]: new RackStateHandler(),
  [DeviceResource.Syringe]: new SyringeStateHandler(),
  [DeviceResource.Water]: new WaterStateHandler(),
  [DeviceResource.Uv]: new UvStateHandler(), [DeviceResource.Valve]: new ValveStateHandler(), [DeviceResource.Z]: new ZStateHandler(),
});
function supportsState(resource: string): resource is SimulatedStateResource {
  return Object.hasOwn(stateHandlers, resource);
}
function dispatchState<R extends SimulatedStateResource>(resource: R, request: RegisteredRequest, context: PicoContext, now: number): void {
  stateHandlers[resource].handle(resource, request, context, now);
}

abstract class PicoCommandHandler<O extends SimulatedOperation> {
  protected readonly requiresIdle: boolean = false;
  handle(command: SimulatedCommand<O>, request: RegisteredRequest, context: PicoContext, now: number): void {
    if (this.requiresIdle && (context.active || context.activeControl())) { context.reject(request, PicoRejectionReason.Busy); return; }
    this.execute(command, request, context, now);
  }
  protected abstract execute(command: SimulatedCommand<O>, request: RegisteredRequest, context: PicoContext, now: number): void;
}
class PingHandler extends PicoCommandHandler<NativeOperation.Ping> {
  protected override execute(_command: SimulatedCommand<NativeOperation.Ping>, request: RegisteredRequest, context: PicoContext, now: number): void {
    context.heartbeat = now + 3000;
    context.result(request, TerminalCode.Ok, `NONE,N,SW,${context.version},3000`);
  }
}
class CapabilitiesHandler extends PicoCommandHandler<NativeOperation.Capabilities> {
  protected override execute(command: SimulatedCommand<NativeOperation.Capabilities>, request: RegisteredRequest, context: PicoContext): void {
    const page = simulatedCapabilityPage(command.params.page, context.valveMinimum);
    if (!page) { context.reject(request, ParameterError.BadArgument); return; }
    context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, page.page, page.next_page, page.resource, page.unit,
      Number(page.can_move), Number(page.can_home), Number(page.can_abort), Number(page.can_halt), Number(page.can_report_executed_steps), Number(page.ref_required),
      page.min_position ?? "?", page.max_position ?? "?", page.max_delta ?? "?", page.min_speed ?? "?", page.max_speed ?? "?", Number(page.verified)].join(","));
  }
}
class ProbeHandler extends PicoCommandHandler<NativeOperation.Probe> {
  protected override execute(command: SimulatedCommand<NativeOperation.Probe>, request: RegisteredRequest, context: PicoContext): void {
    const { board } = command.params;
    const counts = board === Board.B1 ? [context.platform.x.counter, context.platform.x.counter, context.platform.y.counter, context.z.counter, null]
      : [context.pumps.SYRINGE.counter, context.pumps.WATER.counter, 0, context.rack.counter, context.pumps.UV.counter];
    const state = context.active || context.activeControl() ? ProbeRunState.Running : ProbeRunState.Idle;
    context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Board, context.version, board, state,
      CounterSource.Command, ...counts.map(v => v ?? "?")].join(","));
  }
}
class StateHandler extends PicoCommandHandler<NativeOperation.State> {
  protected override execute(command: SimulatedCommand<NativeOperation.State>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const resource = command.params.resource;
    if (!supportsState(resource)) { context.reject(request, ParameterError.Unsupported); return; }
    dispatchState(resource, request, context, now);
  }
}
class ResultQueryHandler extends PicoCommandHandler<NativeOperation.Result> {
  protected override execute(command: SimulatedCommand<NativeOperation.Result>, request: RegisteredRequest, context: PicoContext): void {
    const target = context.retainedRequest(command.params.target_id);
    if (!target || target.id >= request.id) { context.reject(request, PicoRejectionReason.ResultExpired); return; }
    const operation = target.command?.operation;
    if (!target.result || (operation !== NativeOperation.Halt && operation !== NativeOperation.PumpMove && operation !== NativeOperation.Abort)) {
      context.reject(request, ParameterError.Unsupported); return;
    }
    context.result(request, TerminalCode.Ok, `NONE,N,SW;${target.id},${operation},${OperationPhase.Terminal},${target.result.code};${target.result.data}`);
  }
}
class ReferenceHandler extends PicoCommandHandler<NativeOperation.Reference> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Reference>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const params = command.params;
    if (!supportsPosition(params.resource, context)) { context.reject(request, ParameterError.Unsupported); return; }
    const pump = context.positions[params.resource];
    if (context.armed || context.mode === MotionMode.Fault) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    if (pump.version !== params.resource_version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if (!context.inRange(params.resource, params.position_steps)) { context.reject(request, PicoRejectionReason.OutOfRange); return; }
    pump.position = params.position_steps; pump.reference = ReferenceKind.Manual; pump.version++; pump.updated_at = now; context.advancePlatform(params.resource); context.bump();
    context.result(request, TerminalCode.Ok, `NONE,F,OPERATOR,${pump.version},MANUAL,${pump.position}`);
  }
}
class EnableHandler extends PicoCommandHandler<NativeOperation.Enable> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Enable>, request: RegisteredRequest, context: PicoContext): void {
    if (context.armed || context.mode !== MotionMode.Unarmed || !context.boardsStopped) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    context.bump(); context.result(request, TerminalCode.Ok, `NONE,F,SW,${context.version},${command.params.board},CONFIRMED`);
  }
}
class HomeHandler extends PicoCommandHandler<NativeOperation.Home> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Home>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const group = command.params.group;
    const axes = group === DeviceResource.X ? [context.platform.x] : group === DeviceResource.Y ? [context.platform.y]
      : group === DeviceResource.Z ? [context.z] : group === "XY" ? [context.platform.x, context.platform.y] : [];
    if (!axes.length) { context.reject(request, ParameterError.Unsupported); return; }
    if (group !== DeviceResource.Z && !context.zSafe(command.params.z_max_steps)) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    if (!context.armed || context.mode !== MotionMode.Idle) { context.reject(request, PicoRejectionReason.NotArmed); return; }
    const limits = simulatedPositionLimits(DeviceResource.Z);
    if (command.params.speed_raw < limits.min_speed || command.params.speed_raw > limits.max_speed || command.params.timeout_ms > 60000) {
      context.reject(request, PicoRejectionReason.OutOfRange); return;
    }
    const { x, y } = context.platform, z = context.z;
    for (const axis of axes) { axis.reference = ReferenceKind.Home; axis.position = 0; axis.version++; axis.updated_at = now; }
    context.advancePlatform(DeviceResource.Z);
    context.bump(); context.result(request, TerminalCode.Ok, [PicoResultReason.None, Effect.Full, EvidenceBasis.Software,
      context.platform.version, x.reference, x.position ?? "?", y.reference, y.position ?? "?", z.reference, z.position ?? "?"].join(","));
  }
}
class ArmHandler extends PicoCommandHandler<NativeOperation.Arm> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Arm>, request: RegisteredRequest, context: PicoContext): void {
    if (command.params.state_version !== context.version || command.params.profile_version !== 1) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if (context.mode !== MotionMode.Unarmed) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    context.armed = true; context.mode = MotionMode.Idle; context.bump();
    context.result(request, TerminalCode.Ok, `NONE,F,SW,${context.version},${context.mode}`);
  }
}
class DisarmHandler extends PicoCommandHandler<NativeOperation.Disarm> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Disarm>, request: RegisteredRequest, context: PicoContext): void {
    if (command.params.state_version !== context.version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    context.revoke(); context.bump(); context.result(request, TerminalCode.Ok, `NONE,F,SW,${context.version},${context.mode}`);
  }
}
class AbortHandler extends PicoCommandHandler<NativeOperation.Abort> {
  protected override execute(command: SimulatedCommand<NativeOperation.Abort>, request: RegisteredRequest, context: PicoContext, now: number): void {
    if (context.activeControl()) { context.reject(request, PicoRejectionReason.Busy); return; }
    const targetId = command.params.target_id;
    const active = context.active;
    if (active?.request.id === targetId) {
      if (!(active instanceof SimulatedPumpUnit)) { context.reject(request, ParameterError.Unsupported); return; }
      context.beginAbort(request, active, now);
      return;
    }
    const prior = context.retainedRequest(targetId);
    if (prior?.pumpTerminal && targetId === context.lastTerminal) {
      context.reportAbort(request, prior);
      return;
    }
    context.reject(request, active ? PicoRejectionReason.TargetMismatch : PicoRejectionReason.ResultExpired);
  }
}
class HaltHandler extends PicoCommandHandler<NativeOperation.Halt> {
  protected override execute(command: SimulatedCommand<NativeOperation.Halt>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const { target_id, state_version } = command.params, active = context.active;
    if (context.stop || (context.abort && context.abort.target.request.id !== target_id)) { context.reject(request, PicoRejectionReason.Busy); return; }
    if (target_id !== (active?.request.id ?? 0)) { context.reject(request, PicoRejectionReason.TargetMismatch); return; }
    if (active !== null && !(active instanceof SimulatedPumpUnit)) { context.reject(request, ParameterError.Unsupported); return; }
    if (target_id === 0 && state_version !== context.version) { context.reject(request, PicoRejectionReason.StaleState); return; }
    context.armed = false;
    context.mode = MotionMode.Halting;
    context.boardsStopped = false;
    context.bump();
    context.beginHalt(request, active, now);
  }
}
class RecoverHandler extends PicoCommandHandler<NativeOperation.Recover> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Recover>, request: RegisteredRequest, context: PicoContext): void {
    if (command.params.state_version !== context.version || command.params.profile_version !== 1) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if (context.mode !== MotionMode.Hold || context.fault !== PicoFaultCode.None || !context.boardsStopped) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    context.armed = false; context.mode = MotionMode.Unarmed; context.bump();
    context.result(request, TerminalCode.Ok, `NONE,F,SW,${context.version},${context.mode}`);
  }
}
type PumpValveRejection = ParameterError.BadArgument | PicoRejectionReason.VersionMismatch | PicoRejectionReason.InvalidState;
abstract class PicoPumpGuard {
  validateValve(version: number, _valve: Readonly<ValveState>): PumpValveRejection | null {
    return version === 0 ? null : ParameterError.BadArgument;
  }
}
class SyringePumpGuard extends PicoPumpGuard {
  override validateValve(version: number, valve: Readonly<ValveState>): PumpValveRejection | null {
    if (version !== valve.version) return PicoRejectionReason.VersionMismatch;
    return valve.output_us === null ? PicoRejectionReason.InvalidState : null;
  }
}
class WaterPumpGuard extends PicoPumpGuard {}
class UvPumpGuard extends PicoPumpGuard {}
const pumpGuards: Readonly<Record<Pump, PicoPumpGuard>> = Object.freeze({
  [DeviceResource.Syringe]: new SyringePumpGuard(), [DeviceResource.Water]: new WaterPumpGuard(), [DeviceResource.Uv]: new UvPumpGuard(),
});
function pumpRejection(command: NativeCommandOf<NativeOperation.PumpMove>, context: PicoContext): ParameterError | PicoRejectionReason | null {
  const params = command.params, pump = context.pumps[params.pump];
  if (!context.armed || context.mode !== MotionMode.Idle) return PicoRejectionReason.NotArmed;
  if (pump.version !== params.pump_version) return PicoRejectionReason.VersionMismatch;
  const relative = "relative" in params && params.relative === 1;
  if (!relative && (pump.reference !== ReferenceKind.Manual || pump.position === null)) return PicoRejectionReason.ReferenceRequired;
  const valveRejection = pumpGuards[params.pump].validateValve(params.valve_version, context.valve), limits = simulatedPumpLimits(params.pump);
  if (valveRejection !== null) return valveRejection;
  if (params.timeout_ms > 60000 || params.speed_raw < limits.min_speed || params.speed_raw > limits.max_speed
    || Math.abs(params.delta_steps) > limits.max_delta
    || (pump.position === null ? Math.abs(params.delta_steps) > limits.max_position - limits.min_position
      : !context.inRange(params.pump, pump.position + params.delta_steps))
    || (pump.counter !== null && Math.abs(pump.counter + params.delta_steps) > 2_147_483_647)) return PicoRejectionReason.OutOfRange;
  return null;
}
function beginPumps(commands: readonly NativeCommandOf<NativeOperation.PumpMove>[], context: PicoContext, now: number): void {
  for (const command of commands) { const pump = context.pumps[command.params.pump]; pump.version++; pump.updated_at = now; }
  context.mode = MotionMode.Running; context.boardsStopped = false; context.bump();
}
class PumpMoveHandler extends PicoCommandHandler<NativeOperation.PumpMove> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.PumpMove>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const rejected = pumpRejection(command, context);
    if (rejected !== null) { context.reject(request, rejected); return; }
    beginPumps([command], context, now);
    context.active = new SimulatedPumpUnit(request, command, now, context.operationDelayMs);
  }
}
class ParallelPumpHandler extends PicoCommandHandler<NativeOperation.Parallel> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Parallel>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const [syringe, water] = command.params.members;
    if (syringe.operation !== NativeOperation.PumpMove) { context.reject(request, ParameterError.Unsupported); return; }
    const rejected = pumpRejection(syringe, context) ?? pumpRejection(water, context);
    if (rejected !== null) { context.reject(request, rejected); return; }
    const members = [syringe, water] as const;
    beginPumps(members, context, now);
    context.active = new SimulatedParallelPumpUnit(request, members, now, context.operationDelayMs);
  }
}
class MoveZHandler extends PicoCommandHandler<NativeOperation.MoveZ> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.MoveZ>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const params = command.params, z = context.z, limits = simulatedPositionLimits(DeviceResource.Z);
    if (!context.armed || context.mode !== MotionMode.Idle) { context.reject(request, PicoRejectionReason.NotArmed); return; }
    if (z.version !== params.z_version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if ((z.reference !== ReferenceKind.Manual && z.reference !== ReferenceKind.Home) || z.position === null) { context.reject(request, PicoRejectionReason.ReferenceRequired); return; }
    if (params.timeout_ms > 60000 || params.speed_raw < limits.min_speed || params.speed_raw > limits.max_speed
      || Math.abs(params.dz) > limits.max_delta || !context.inRange(DeviceResource.Z, z.position + params.dz)
      || (z.counter !== null && Math.abs(z.counter + params.dz) > 2_147_483_647)) { context.reject(request, PicoRejectionReason.OutOfRange); return; }
    z.version++; z.updated_at = now; context.platform.version++;
    context.mode = MotionMode.Running; context.boardsStopped = false; context.bump();
    context.active = new SimulatedZUnit(request, command, now, context.operationDelayMs);
  }
}
function positionRejection(state: AxisMotionState, resource: DeviceResource.X | DeviceResource.Y | DeviceResource.Rack, delta: number, speed: number, context: PicoContext): PicoRejectionReason | null {
  if ((state.reference !== ReferenceKind.Manual && state.reference !== ReferenceKind.Home) || state.position === null) return PicoRejectionReason.ReferenceRequired;
  const limits = simulatedPositionLimits(resource);
  if (speed < limits.min_speed || speed > limits.max_speed || Math.abs(delta) > limits.max_delta
    || !context.inRange(resource, state.position + delta) || (state.counter !== null && Math.abs(state.counter + delta) > 2_147_483_647)) return PicoRejectionReason.OutOfRange;
  return null;
}
class MoveXyHandler extends PicoCommandHandler<NativeOperation.MoveXy> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.MoveXy>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const params = command.params, platform = context.platform;
    if (!context.armed || context.mode !== MotionMode.Idle) { context.reject(request, PicoRejectionReason.NotArmed); return; }
    if (params.platform_version !== platform.version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    const rejected = positionRejection(platform.x, DeviceResource.X, params.dx, params.sx, context)
      ?? positionRejection(platform.y, DeviceResource.Y, params.dy, params.sy, context);
    if (rejected !== null) { context.reject(request, rejected); return; }
    if ((context.z.reference !== ReferenceKind.Manual && context.z.reference !== ReferenceKind.Home) || context.z.position === null) { context.reject(request, PicoRejectionReason.ReferenceRequired); return; }
    if (!context.zSafe(params.z_max_steps)) { context.reject(request, PicoRejectionReason.InvalidState); return; }
    if (params.timeout_ms > 60000) { context.reject(request, PicoRejectionReason.OutOfRange); return; }
    for (const state of [platform.x, platform.y]) { state.version++; state.updated_at = now; }
    platform.version++; context.bump(); context.mode = MotionMode.Running; context.boardsStopped = false;
    context.active = new SimulatedXyUnit(request, command, now, context.operationDelayMs);
  }
}
class RackMoveHandler extends PicoCommandHandler<NativeOperation.RackMove> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.RackMove>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const params = command.params, rack = context.rack;
    if (!context.armed || context.mode !== MotionMode.Idle) { context.reject(request, PicoRejectionReason.NotArmed); return; }
    if (rack.version !== params.rack_version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if (params.timeout_ms > 60000) { context.reject(request, PicoRejectionReason.OutOfRange); return; }
    const rejected = positionRejection(rack, DeviceResource.Rack, params.delta_steps, params.speed_raw, context);
    if (rejected !== null) { context.reject(request, rejected); return; }
    rack.version++; rack.updated_at = now; context.bump(); context.mode = MotionMode.Running; context.boardsStopped = false;
    context.active = new SimulatedRackUnit(request, command, now, context.operationDelayMs);
  }
}
class ValveHandler extends PicoCommandHandler<NativeOperation.Valve> {
  protected override readonly requiresIdle = true;
  protected override execute(command: SimulatedCommand<NativeOperation.Valve>, request: RegisteredRequest, context: PicoContext, now: number): void {
    const { params } = command, valve = context.valve;
    if (!context.armed || context.mode !== MotionMode.Idle) { context.reject(request, PicoRejectionReason.NotArmed); return; }
    if (params.valve_version !== valve.version) { context.reject(request, PicoRejectionReason.VersionMismatch); return; }
    if (params.pulse_width_us < context.valveMinimum || params.pulse_width_us > 2500 || params.settle_ms > 60000) { context.reject(request, PicoRejectionReason.OutOfRange); return; }
    valve.version++; valve.output_us = params.pulse_width_us; valve.updated_at = now;
    context.mode = MotionMode.Running; context.bump(); context.active = new SimulatedValveUnit(request, command, now);
  }
}
const commandHandlers: { readonly [O in SimulatedOperation]: PicoCommandHandler<O> } = Object.freeze({
  [NativeOperation.Ping]: new PingHandler(),
  [NativeOperation.Probe]: new ProbeHandler(),
  [NativeOperation.Capabilities]: new CapabilitiesHandler(),
  [NativeOperation.State]: new StateHandler(),
  [NativeOperation.Result]: new ResultQueryHandler(),
  [NativeOperation.Abort]: new AbortHandler(),
  [NativeOperation.Reference]: new ReferenceHandler(),
  [NativeOperation.Enable]: new EnableHandler(),
  [NativeOperation.Arm]: new ArmHandler(),
  [NativeOperation.Home]: new HomeHandler(), [NativeOperation.Disarm]: new DisarmHandler(),
  [NativeOperation.PumpMove]: new PumpMoveHandler(), [NativeOperation.Parallel]: new ParallelPumpHandler(), [NativeOperation.MoveZ]: new MoveZHandler(), [NativeOperation.MoveXy]: new MoveXyHandler(),
  [NativeOperation.RackMove]: new RackMoveHandler(), [NativeOperation.Halt]: new HaltHandler(), [NativeOperation.Recover]: new RecoverHandler(), [NativeOperation.Valve]: new ValveHandler(),
});
function supportsCommand(command: NativeCommandDescription): command is SimulatedCommand<SimulatedOperation> {
  return Object.hasOwn(commandHandlers, command.operation);
}
function dispatchCommand<O extends SimulatedOperation>(command: SimulatedCommand<O>, request: RegisteredRequest, context: PicoContext, now: number): void {
  commandHandlers[command.operation].handle(command, request, context, now);
}

class PicoContext {
  private readonly decoder = new FrameDecoder(SIMULATED_PICO_LIMITS.frame);
  private readonly registry = createNativeCommandRegistry();
  readonly pumps: Record<Pump, AxisMotionState> = {
    [DeviceResource.Syringe]: { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 },
    [DeviceResource.Water]: { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 },
    [DeviceResource.Uv]: { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 },
  };
  readonly z: AxisMotionState = { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 };
  readonly rack: AxisMotionState = { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 };
  readonly platform: PlatformMotionState = { version: 1,
    x: { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 },
    y: { version: 1, reference: ReferenceKind.None, position: null, counter: 0, updated_at: 0 } };
  readonly positions: Readonly<Record<SimulatedPositionResource, AxisMotionState>> = Object.freeze({ ...this.pumps,
    [DeviceResource.X]: this.platform.x, [DeviceResource.Y]: this.platform.y, [DeviceResource.Z]: this.z, [DeviceResource.Rack]: this.rack });
  private readonly retained = new Map<number, RegisteredRequest>();
  lastReceived = 0;
  lastTerminal = 0;
  version = 1;
  private synced = false;
  armed = false;
  mode: MotionMode.Unarmed | MotionMode.Idle | MotionMode.Running | MotionMode.Aborting | MotionMode.Halting | MotionMode.Hold | MotionMode.Fault = MotionMode.Unarmed;
  heartbeat = 0;
  readonly valve: ValveState = { version: 1, output_us: null, updated_at: 0 };
  active: SimulatedPicoUnit | null = null;
  stop: HaltTransaction | null = null;
  abort: AbortTransaction | null = null;
  private control: RegisteredRequest | null = null;
  private companionControl: RegisteredRequest | null = null;
  boardsStopped = true;
  fault: PicoFaultCode = PicoFaultCode.None;

  constructor(private readonly emit: (bytes: Uint8Array) => void, readonly operationDelayMs: number, readonly valveMinimum: number) {}

  receive(bytes: Uint8Array, now: number): void {
    this.tick(now);
    for (const decoded of this.decoder.push(bytes)) {
      if (decoded.kind === FrameParseKind.Error) { this.protocolError(decoded.code, decoded.received_id); continue; }
      const frame = decoded.frame;
      if (frame.kind !== FrameKind.Q) { this.protocolError(FrameParseError.BadFrame, frame.id); continue; }
      if (frame.code === SyncOperation.Sync) { this.synchronize(frame.data, now); continue; }
      if (!this.synced) { this.errorEvent(PicoEventReason.NeedSync, frame.id); continue; }
      const decodedCommand = this.registry.decode(frame.code, frame.data);
      const content = decodedCommand.ok ? JSON.stringify(decodedCommand.command) : `${frame.code}|${frame.data}`;
      if (frame.id <= this.lastReceived) {
        const prior = this.retained.get(frame.id);
        if (!prior) this.errorEvent(PicoEventReason.StaleId, frame.id);
        else if (prior.content !== content) this.protocolError(PicoProtocolReason.IdConflict, frame.id);
        else { this.send(FrameKind.A, frame.id, At1RegistrationCode.Registered, "-"); if (prior.result) this.emitFrame(prior.result); }
        continue;
      }
      if (frame.id !== this.lastReceived + 1) { this.protocolError(PicoProtocolReason.SequenceGap, frame.id); continue; }
      const request: RegisteredRequest = { id: frame.id, content, command: decodedCommand.ok ? decodedCommand.command : null, result: null };
      this.lastReceived = frame.id; this.retained.set(frame.id, request); this.prune();
      this.send(FrameKind.A, frame.id, At1RegistrationCode.Registered, "-");
      if (!decodedCommand.ok) this.reject(request, decodedCommand.reason);
      else if (!supportsCommand(decodedCommand.command)) this.reject(request, ParameterError.Unsupported);
      else dispatchCommand(decodedCommand.command, request, this, now);
    }
  }

  private synchronize(challenge: string, now: number): void {
    if (!decodeSync(challenge).ok) { this.protocolError(ParameterError.BadArgument, 0); return; }
    this.revoke(); this.synced = true; this.heartbeat = now + 3000; this.bump();
    this.send(FrameKind.R, 0, TerminalCode.Ok, [PicoResultReason.None, Effect.None, EvidenceBasis.Software, challenge, "simulated-1", 1, this.lastReceived,
      CommunicationState.Synced, this.mode, this.version, ...this.executionFields(), 4096, 2, 3000, 60000].join(","));
  }
  executionFields() {
    const motion = this.active, control = this.activeControl();
    const active = motion ? [motion.request.id, motion.operation, motion.count] : [0, ResultPresence.None, 0];
    return [...active, this.lastTerminal, control?.id ?? 0, control?.command?.operation ?? ResultPresence.None];
  }
  activeControl(): RegisteredRequest | undefined { return this.stop?.request ?? this.abort?.request; }

  beginAbort(request: RegisteredRequest, target: SimulatedPumpUnit, now: number): void {
    this.mode = MotionMode.Aborting;
    this.bump();
    this.control = request;
    this.companionControl = null;
    this.abort = { request, target, confirmed_at: now + 5 };
  }

  beginHalt(request: RegisteredRequest, target: SimulatedPumpUnit | null, now: number): void {
    const upgraded = this.abort;
    this.abort = null;
    this.control = request;
    this.companionControl = upgraded?.request ?? null;
    this.stop = { request, target, upgraded, b1_at: now + 5, b2_at: upgraded?.confirmed_at ?? now + 10, b1: StopState.Sent };
  }

  reportAbort(request: RegisteredRequest, target: RegisteredRequest, upgraded = false): void {
    const { pumpTerminal: original, result } = target;
    if (!original || !result) { this.reject(request, PicoRejectionReason.TargetMismatch); return; }
    const { pump, board_delta, resource_version, requested_steps } = original;
    const { code, fields: head } = abortResultHead(upgraded, original);
    const fields = [...head, target.id, this.version, this.mode,
      pump, resource_version, upgraded ? StopState.Confirmed : StopState.NotSent, StopState.Confirmed,
      requested_steps, board_delta ?? "?", OperationPhase.Terminal, original.code];
    if (this.control !== request && !upgraded && this.fault === PicoFaultCode.None) {
      this.control = request;
      this.companionControl = null;
    }
    this.result(request, code, `${fields.join(",")};${result.data}`);
    this.prune();
  }

  tick(now: number): void {
    if (this.synced && now >= this.heartbeat) this.protocolError(PicoProtocolReason.HeartbeatTimeout, null);
    this.advanceStop(now);
    if (this.stop) return;
    if (this.abort) { this.advanceAbort(this.abort, now); return; }
    const motion = this.active;
    if (!motion || now < Math.min(motion.finish_at, motion.deadline)) return;
    this.finishMotion(motion, now);
  }

  private clearMotion(motion: SimulatedPicoUnit): void {
    this.active = null;
    this.bump();
    this.lastTerminal = motion.request.id;
  }

  private finishMotion(motion: SimulatedPicoUnit, now: number): void {
    this.clearMotion(motion);
    motion.finish(this, now);
    this.prune();
  }

  private advanceAbort(abort: AbortTransaction, now: number): void {
    const { target, confirmed_at } = abort;
    const naturalEnd = Math.min(target.finish_at, target.deadline);
    if (now < Math.min(naturalEnd, confirmed_at)) return;
    this.abort = null;
    if (naturalEnd <= confirmed_at || target.requestedSteps === 0) this.finishMotion(target, Math.min(naturalEnd, now));
    else {
      this.clearMotion(target);
      target.abort(this, confirmed_at);
    }
    this.reportAbort(abort.request, target.request);
  }

  private advanceStop(now: number): void {
    const stop = this.stop;
    if (!stop) return;
    if (now >= stop.b1_at) stop.b1 = StopState.Confirmed;
    if (now < Math.max(stop.b1_at, stop.b2_at)) return;
    this.stop = null;
    this.boardsStopped = true;
    this.bump();
    const target = stop.target;
    if (target) {
      this.active = null;
      this.lastTerminal = target.request.id;
    }
    const targetData = target?.halt(this, now) ?? "-";
    this.mode = this.fault === PicoFaultCode.None ? MotionMode.Hold : MotionMode.Fault;
    const targetFields = target ? [target.operation, OperationPhase.Terminal, TerminalCode.Unknown]
      : [ResultPresence.None, ResultPresence.None, ResultPresence.None];
    const fields = [PicoResultReason.None, Effect.Full, EvidenceBasis.Board, target?.request.id ?? 0,
      this.version, this.mode, stop.b1, StopState.Confirmed, ...targetFields];
    if (stop.upgraded) this.reportAbort(stop.upgraded.request, stop.upgraded.target.request, true);
    this.result(stop.request, TerminalCode.Ok, `${fields.join(",")};${targetData}`);
    this.prune();
  }
  nextWake(): number | null {
    const motion = this.stop ? null : this.active;
    const stop = this.stop;
    const times = [this.synced ? this.heartbeat : Infinity, motion?.finish_at ?? Infinity, motion?.deadline ?? Infinity,
      this.abort?.confirmed_at ?? Infinity, stop?.b1 === StopState.Sent ? stop.b1_at : Infinity,
      stop ? Math.max(stop.b1_at, stop.b2_at) : Infinity];
    const next = Math.min(...times); return Number.isFinite(next) ? next : null;
  }

  zSafe(maximum = 0): boolean { return (this.z.reference === ReferenceKind.Manual || this.z.reference === ReferenceKind.Home) && this.z.position !== null && this.z.position <= maximum && maximum <= simulatedPositionLimits(DeviceResource.Z).max_position && !(this.active?.busy(DeviceResource.Z) ?? false); }
  advancePlatform(resource: SimulatedPositionResource): void { if (Object.hasOwn(platformResources, resource)) this.platform.version++; }
  inRange(resource: SimulatedPositionResource, position: number): boolean {
    const limits = simulatedPositionLimits(resource);
    return position >= limits.min_position && position <= limits.max_position;
  }
  bump(): void { this.version++; }
  revoke(): void { this.armed = false; if (this.mode === MotionMode.Idle) this.mode = MotionMode.Unarmed; }
  private protocolError(reason: PicoProtocolErrorReason, received: number | null): void {
    this.revoke(); this.synced = false; this.bump(); this.errorEvent(reason, received);
  }
  private errorEvent(reason: PicoErrorEventReason, received: number | null): void {
    this.send(FrameKind.E, 0, At1EventCode.Error, `${reason},${received ?? "?"},${Math.min(MAX_REQUEST_ID, this.lastReceived + 1)},${this.version}`);
  }
  retainedRequest(id: number): RegisteredRequest | undefined { return this.retained.get(id); }
  reject(request: RegisteredRequest, reason: ParameterError | PicoRejectionReason): void { this.result(request, TerminalCode.Rejected, `${reason},N,SW`); }
  result(request: RegisteredRequest, code: PicoResultCode, data: string): void {
    request.result = { kind: FrameKind.R, id: request.id, code, data }; this.emitFrame(request.result);
  }
  private send(kind: FrameKind.R | FrameKind.A | FrameKind.E, id: number, code: PicoSendCode, data: string): void { this.emitFrame({ kind, id, code, data }); }
  private emitFrame(frame: WireFrame): void { this.emit(encodeFrame(frame, SIMULATED_PICO_LIMITS.frame)); }
  private prune(): void {
    for (const id of this.retained.keys()) {
      if (id !== this.lastReceived && id !== this.lastTerminal && id !== this.active?.request.id
        && id !== this.control?.id && id !== this.companionControl?.id) this.retained.delete(id);
    }
  }
}

export class SimulatedPico {
  private readonly context: PicoContext;
  constructor(emit: (bytes: Uint8Array) => void, operationDelayMs = 100, syringeOnly = false) {
    this.context = new PicoContext(emit, operationDelayMs, syringeOnly ? 499 : 500);
  }
  receive(bytes: Uint8Array, now: number): void { this.context.receive(bytes, now); }
  tick(now: number): void { this.context.tick(now); }
  nextWake(): number | null { return this.context.nextWake(); }
}
