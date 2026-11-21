import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription, NativeCommandOf, Pump, StateResource } from "../../../../contracts/src/device.js";
import { Effect, EvidenceBasis, MotionMode, OperationPhase, ReferenceKind, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";

export enum PicoFaultCode { None = "NONE", OperationTimeout = "OPERATION_TIMEOUT", HaltRequested = "HALT_REQUESTED" }
export type AxisMotionState = { version: number; reference: ReferenceKind.None | ReferenceKind.Manual | ReferenceKind.Unknown;
  position: number | null; counter: number | null; updated_at: number };
export type PlatformMotionState = { version: number; x: AxisMotionState; y: AxisMotionState };
export type ValveState = { version: number; output_us: number | null; updated_at: number };
type PumpTerminal = Readonly<{
  pump: Pump; resource_version: number; requested_steps: number;
}> & (Readonly<{
  code: TerminalCode.Ok | TerminalCode.Aborted; reason: PicoFaultCode.None;
  effect: Effect.None | Effect.Full | Effect.Partial; basis: EvidenceBasis.Software | EvidenceBasis.Board; board_delta: number;
}> | Readonly<{
  code: TerminalCode.Unknown; reason: PicoFaultCode.OperationTimeout | PicoFaultCode.HaltRequested;
  effect: Effect.Unknown; basis: EvidenceBasis.Unknown; board_delta: null;
}>);
export type RegisteredRequest = {
  id: number; content: string; command: NativeCommandDescription | null; result: WireFrame | null; pumpTerminal?: PumpTerminal;
};
export interface SimulatedUnitContext {
  readonly pumps: Record<Pump, AxisMotionState>;
  readonly z: AxisMotionState;
  readonly rack: AxisMotionState;
  readonly platform: PlatformMotionState;
  readonly valve: ValveState;
  armed: boolean;
  mode: MotionMode.Unarmed | MotionMode.Idle | MotionMode.Running | MotionMode.Aborting | MotionMode.Halting | MotionMode.Hold | MotionMode.Fault;
  fault: PicoFaultCode;
  boardsStopped: boolean;
  result(request: RegisteredRequest, code: TerminalCode.Ok | TerminalCode.Unknown | TerminalCode.Aborted, data: string): void;
}
export abstract class SimulatedPicoUnit {
  abstract readonly operation: NativeOperation.PumpMove | NativeOperation.Valve | NativeOperation.Parallel | NativeOperation.MoveZ | NativeOperation.MoveXy | NativeOperation.RackMove;
  readonly count: number = 1;
  protected constructor(readonly request: RegisteredRequest, readonly finish_at: number, readonly deadline: number) {}
  abstract busy(resource: StateResource): boolean;
  abstract finish(context: SimulatedUnitContext, now: number): void;
}
function encodePumpTerminal(result: PumpTerminal): string {
  return [result.reason, result.effect, result.basis, result.resource_version, result.requested_steps, result.requested_steps, result.board_delta ?? "?"].join(",");
}
function finishPumps(context: SimulatedUnitContext, commands: readonly NativeCommandOf<NativeOperation.PumpMove>[], now: number, fault: PicoFaultCode): PumpTerminal[] {
  const results = commands.map(({ params }) => {
    const { pump: resource, delta_steps: delta } = params, pump = context.pumps[resource];
    pump.version++; pump.updated_at = now;
    const payload = { pump: resource, resource_version: pump.version, requested_steps: delta };
    if (fault !== PicoFaultCode.None) {
      pump.reference = ReferenceKind.Unknown; pump.position = null; pump.counter = null;
      return { ...payload, code: TerminalCode.Unknown, reason: fault, effect: Effect.Unknown, basis: EvidenceBasis.Unknown, board_delta: null } as const;
    }
    if (pump.position !== null) pump.position += delta;
    if (pump.counter !== null) pump.counter += delta;
    return { ...payload, code: TerminalCode.Ok, reason: PicoFaultCode.None,
      effect: delta === 0 ? Effect.None : Effect.Full, basis: EvidenceBasis.Software, board_delta: delta } as const;
  });
  if (fault !== PicoFaultCode.None) { context.armed = false; context.mode = MotionMode.Fault; context.fault = fault; }
  else { context.boardsStopped = true; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold; }
  return results;
}
export type SimulatedPumpPair = Extract<NativeCommandOf<NativeOperation.Parallel>["params"]["members"],
  readonly [{ operation: NativeOperation.PumpMove }, { operation: NativeOperation.PumpMove }]>;
export class SimulatedPumpUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.PumpMove;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.PumpMove>, private readonly startedAt: number, delay: number) {
    super(request, startedAt + delay, startedAt + command.params.timeout_ms);
  }
  get pump(): Pump { return this.command.params.pump; }
  get requestedSteps(): number { return this.command.params.delta_steps; }
  override busy(resource: StateResource): boolean { return this.pump === resource; }
  abort(context: SimulatedUnitContext, stoppedAt: number): void {
    const pump = context.pumps[this.pump], requested = this.command.params.delta_steps;
    const fraction = Math.max(0, stoppedAt - this.startedAt) / (this.finish_at - this.startedAt);
    const executed = Math.trunc(requested * fraction);
    pump.version++;
    pump.updated_at = stoppedAt;
    if (pump.position !== null) pump.position += executed;
    if (pump.counter !== null) pump.counter += executed;
    context.boardsStopped = true;
    context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold;
    this.recordTerminal(context, {
      code: TerminalCode.Aborted, reason: PicoFaultCode.None, effect: executed === 0 ? Effect.None : Effect.Partial, basis: EvidenceBasis.Board,
      pump: this.pump, resource_version: pump.version, requested_steps: requested, board_delta: executed,
    });
  }
  override finish(context: SimulatedUnitContext, now: number): void {
    const timedOut = this.deadline < this.finish_at;
    const fault = timedOut ? PicoFaultCode.OperationTimeout : PicoFaultCode.None;
    this.recordTerminal(context, finishPumps(context, [this.command], now, fault)[0]!);
  }
  halt(context: SimulatedUnitContext, now: number): string {
    return this.recordTerminal(context, finishPumps(context, [this.command], now, PicoFaultCode.HaltRequested)[0]!);
  }
  private recordTerminal(context: SimulatedUnitContext, terminal: PumpTerminal): string {
    const data = encodePumpTerminal(terminal);
    this.request.pumpTerminal = terminal;
    context.result(this.request, terminal.code, data);
    return data;
  }
}
export class SimulatedParallelPumpUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.Parallel;
  override readonly count = 2;
  constructor(request: RegisteredRequest, private readonly members: SimulatedPumpPair, now: number, delay: number) {
    super(request, now + delay, now + Math.min(...members.map(member => member.params.timeout_ms)));
  }
  override busy(resource: StateResource): boolean { return this.members.some(member => member.params.pump === resource); }
  override finish(context: SimulatedUnitContext, now: number): void {
    const timedOut = this.deadline < this.finish_at, code = timedOut ? TerminalCode.Unknown : TerminalCode.Ok;
    const effect = timedOut ? Effect.Unknown : this.members.every(member => member.params.delta_steps === 0) ? Effect.None : Effect.Full;
    const head = timedOut ? `${PicoFaultCode.OperationTimeout},${effect},${EvidenceBasis.Unknown}` : `NONE,${effect},${EvidenceBasis.Software}`;
    const fault = timedOut ? PicoFaultCode.OperationTimeout : PicoFaultCode.None;
    const members = finishPumps(context, this.members, now, fault).map((terminal, index) =>
      `${index},${NativeOperation.PumpMove},${OperationPhase.Terminal},${terminal.code},${encodePumpTerminal(terminal)}`);
    context.result(this.request, code, `${head};2;${members.join(";")}`);
  }
}
export class SimulatedZUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.MoveZ;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.MoveZ>, now: number, delay: number) {
    super(request, now + delay, now + command.params.timeout_ms);
  }
  override busy(resource: StateResource): boolean { return resource === DeviceResource.Z; }
  override finish(context: SimulatedUnitContext, now: number): void {
    const z = context.z, delta = this.command.params.dz, timedOut = this.deadline < this.finish_at;
    z.version++; z.updated_at = now; context.platform.version++;
    if (timedOut) {
      z.reference = ReferenceKind.Unknown; z.position = null; z.counter = null;
      context.armed = false; context.mode = MotionMode.Fault; context.fault = PicoFaultCode.OperationTimeout;
      context.result(this.request, TerminalCode.Unknown, `OPERATION_TIMEOUT,U,UNKNOWN,${z.version},${delta},${delta},?`);
      return;
    }
    if (z.position !== null) z.position += delta;
    if (z.counter !== null) z.counter += delta;
    context.boardsStopped = true; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold;
    context.result(this.request, TerminalCode.Ok, `NONE,${delta === 0 ? Effect.None : Effect.Full},SW,${z.version},${delta},${delta},${delta}`);
  }
}
export class SimulatedRackUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.RackMove;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.RackMove>, now: number, delay: number) {
    super(request, now + delay, now + command.params.timeout_ms);
  }
  override busy(resource: StateResource): boolean { return resource === DeviceResource.Rack; }
  override finish(context: SimulatedUnitContext, now: number): void {
    const rack = context.rack, delta = this.command.params.delta_steps, timedOut = this.deadline < this.finish_at;
    rack.version++; rack.updated_at = now;
    if (timedOut) {
      rack.reference = ReferenceKind.Unknown; rack.position = null; rack.counter = null;
      context.armed = false; context.mode = MotionMode.Fault; context.fault = PicoFaultCode.OperationTimeout;
      context.result(this.request, TerminalCode.Unknown, `OPERATION_TIMEOUT,U,UNKNOWN,${rack.version},${delta},${delta},?`);
      return;
    }
    if (rack.position !== null) rack.position += delta;
    if (rack.counter !== null) rack.counter += delta;
    context.boardsStopped = true; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold;
    context.result(this.request, TerminalCode.Ok, `NONE,${delta === 0 ? Effect.None : Effect.Full},SW,${rack.version},${delta},${delta},${delta}`);
  }
}
export class SimulatedXyUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.MoveXy;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.MoveXy>, now: number, delay: number) {
    super(request, now + delay, now + command.params.timeout_ms);
  }
  override busy(resource: StateResource): boolean { return resource === DeviceResource.X || resource === DeviceResource.Y; }
  override finish(context: SimulatedUnitContext, now: number): void {
    const { dx, dy } = this.command.params, platform = context.platform, timedOut = this.deadline < this.finish_at;
    for (const { state, delta } of [{ state: platform.x, delta: dx }, { state: platform.y, delta: dy }]) {
      state.version++; state.updated_at = now;
      if (timedOut) { state.reference = ReferenceKind.Unknown; state.position = null; state.counter = null; }
      else {
        if (state.position !== null) state.position += delta;
        if (state.counter !== null) state.counter += delta;
      }
    }
    platform.version++;
    if (timedOut) { context.armed = false; context.mode = MotionMode.Fault; context.fault = PicoFaultCode.OperationTimeout; }
    else { context.boardsStopped = true; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold; }
    const head = timedOut ? `OPERATION_TIMEOUT,U,UNKNOWN` : `NONE,${dx === 0 && dy === 0 ? Effect.None : Effect.Full},SW`;
    const counts = timedOut ? "?,?,?" : `${dx},${dx},${dy}`;
    context.result(this.request, timedOut ? TerminalCode.Unknown : TerminalCode.Ok, `${head},${platform.version},${dx},${dy},${dx},${dy},${counts}`);
  }
}
export class SimulatedValveUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.Valve;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.Valve>, private readonly started_at: number) {
    super(request, started_at + command.params.settle_ms, started_at + command.params.settle_ms);
  }
  override busy(resource: StateResource): boolean { return resource === DeviceResource.Valve; }
  override finish(context: SimulatedUnitContext, now: number): void {
    const valve = context.valve;
    valve.version++; valve.updated_at = now; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold;
    context.result(this.request, TerminalCode.Ok, `NONE,F,OUTPUT,${valve.version},${this.command.params.pulse_width_us},${Math.floor(now - this.started_at)}`);
  }
}
