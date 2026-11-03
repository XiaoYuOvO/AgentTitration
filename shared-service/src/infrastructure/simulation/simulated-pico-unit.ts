import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf, Pump, StateResource } from "../../../../contracts/src/device.js";
import { Effect, MotionMode, ReferenceKind, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { WireFrame } from "../../ports/device.js";

export enum PicoFaultCode { None = "NONE", OperationTimeout = "OPERATION_TIMEOUT" }
export type PumpState = { version: number; reference: ReferenceKind.None | ReferenceKind.Manual | ReferenceKind.Unknown;
  position: number | null; counter: number | null; updated_at: number };
export type ValveState = { version: number; output_us: number | null; updated_at: number };
export type RegisteredRequest = { id: number; content: string; result: WireFrame | null };
export interface SimulatedUnitContext {
  readonly pumps: Record<Pump, PumpState>;
  readonly valve: ValveState;
  armed: boolean;
  mode: MotionMode.Unarmed | MotionMode.Idle | MotionMode.Running | MotionMode.Halting | MotionMode.Hold | MotionMode.Fault;
  fault: PicoFaultCode;
  boardsStopped: boolean;
  result(request: RegisteredRequest, code: TerminalCode.Ok | TerminalCode.Unknown, data: string): void;
}
export abstract class SimulatedPicoUnit {
  abstract readonly operation: NativeOperation.PumpMove | NativeOperation.Valve;
  protected constructor(readonly request: RegisteredRequest, readonly finish_at: number, readonly deadline: number) {}
  abstract busy(resource: StateResource): boolean;
  abstract finish(context: SimulatedUnitContext, now: number): void;
}
export class SimulatedPumpUnit extends SimulatedPicoUnit {
  override readonly operation = NativeOperation.PumpMove;
  constructor(request: RegisteredRequest, private readonly command: NativeCommandOf<NativeOperation.PumpMove>, now: number, delay: number) {
    super(request, now + delay, now + command.params.timeout_ms);
  }
  override busy(resource: StateResource): boolean { return this.command.params.pump === resource; }
  override finish(context: SimulatedUnitContext, now: number): void {
    const { pump: resource, delta_steps: delta } = this.command.params, pump = context.pumps[resource];
    pump.version++; pump.updated_at = now;
    if (this.deadline < this.finish_at) {
      pump.reference = ReferenceKind.Unknown; pump.position = null; pump.counter = null;
      context.armed = false; context.mode = MotionMode.Fault; context.fault = PicoFaultCode.OperationTimeout;
      context.result(this.request, TerminalCode.Unknown, `OPERATION_TIMEOUT,U,UNKNOWN,${pump.version},${delta},${delta},?`);
    } else {
      if (pump.position !== null) pump.position += delta;
      if (pump.counter !== null) pump.counter += delta;
      context.boardsStopped = true; context.mode = context.armed ? MotionMode.Idle : MotionMode.Hold;
      context.result(this.request, TerminalCode.Ok, `NONE,${delta === 0 ? Effect.None : Effect.Full},SW,${pump.version},${delta},${delta},${delta}`);
    }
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
