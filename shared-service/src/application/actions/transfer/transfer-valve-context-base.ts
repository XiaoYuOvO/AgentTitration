import { TransferStage, type DependencyVersions, type TransferPositionRequest } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation, type NativeCommandOf } from "../../../../../contracts/src/device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy } from "../../../domain/collections.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { needleTransferValve } from "../../../domain/needle-transfer-valve.js";
import { TransferPositionError } from "./position-motion.js";
import { requireValve, isAxisAtPosition, valveReady, ValveContextError, ValveContextErrorCode as Code } from "./valve-context-support.js";

type TransferContext = Readonly<{
  definition: ValidatedTaskDefinition; task: SimulationTaskEntity; device: SimulationDeviceEntity;
  request: TransferPositionRequest; transfer: { readonly stage: TransferStage };
  preconditionFailure(): unknown; dependencies(device: SimulationDeviceEntity): DependencyVersions;
}>;
function atTransferPosition(context: TransferContext): boolean {
  try {
    const { x_steps, y_steps, z_steps } = context.definition.resolvePosition(context.request);
    return isAxisAtPosition(context.device, DeviceResource.X, x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, y_steps)
      && isAxisAtPosition(context.device, DeviceResource.Z, z_steps);
  } catch (cause) { if (cause instanceof TransferLocationError) return false; throw cause; }
}
export abstract class TransferValveContextBase<C extends TransferContext> {
  readonly command: NativeCommandOf<NativeOperation.Valve>;
  protected constructor(protected readonly context: C, output: "intake_us" | "dispense_us") {
    requireValve(context.transfer.stage === TransferStage.Valve);
    const configuration = needleTransferValve(context.definition.snapshot.actions), version = context.device.value.liquid_path.valve.valve_version;
    requireValve(configuration !== undefined, Code.PreconditionFailed);
    requireValve(context.preconditionFailure() === null && valveReady(context.device) && version !== null && atTransferPosition(context), Code.PreconditionFailed);
    this.command = immutableCopy({ operation: NativeOperation.Valve, params: { pulse_width_us: configuration[output],
      settle_ms: configuration.settle_ms, valve_version: version } });
    Object.freeze(this);
  }
  protected static capture<C>(create: () => C): C {
    try { return create(); }
    catch (cause) { if (cause instanceof TransferPositionError) throw new ValveContextError(Code.InvalidState, { cause }); throw cause; }
  }
  get task() { return this.context.task; }
  get device() { return this.context.device; }
  dependencies(device = this.device) { return this.context.dependencies(device); }
}
