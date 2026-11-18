import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { immutableCopy } from "../../domain/collections.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TitrationTargetContext } from "./titration-target-context.js";
import type { TitrationTargetInput } from "./titration-target-context.js";
import { TransferPositionError } from "./position-motion.js";
import { requireValve, valveAt, valveReady, WaterValveError, WaterValveErrorCode as Code } from "./valve-context-support.js";

function targetContext(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationTargetContext {
  try { return TitrationTargetContext.create(input, fixed); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new WaterValveError(Code.InvalidState, { cause }); throw cause; }
}
function atTarget(context: TitrationTargetContext): boolean {
  try {
    const target = context.definition.resolvePosition(context.request);
    return valveAt(context.device, DeviceResource.X, target.x_steps) && valveAt(context.device, DeviceResource.Y, target.y_steps) && valveAt(context.device, DeviceResource.Z, target.z_steps);
  } catch (cause) { if (cause instanceof TransferLocationError) return false; throw cause; }
}
export class TitrationDispenseValveContext {
  private constructor(readonly target: TitrationTargetContext, readonly command: NativeCommandOf<NativeOperation.Valve>) { Object.freeze(this); }
  get task() { return this.target.task; }
  get device() { return this.target.device; }
  static create(input: TitrationTargetInput, fixed?: ValidatedTaskDefinition): TitrationDispenseValveContext {
    const context = targetContext(input, fixed); requireValve(context.transfer.stage === TransferStage.Valve);
    const configuration = context.definition.snapshot.actions.transfer_valve, version = context.device.value.liquid_path.valve.valve_version;
    requireValve(configuration !== undefined && configuration.intake_us !== configuration.dispense_us, Code.PreconditionFailed);
    requireValve(context.preconditionFailure() === null && valveReady(context.device) && version !== null && atTarget(context), Code.PreconditionFailed);
    return new TitrationDispenseValveContext(context, immutableCopy({ operation: NativeOperation.Valve,
      params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.settle_ms, valve_version: version } }));
  }
  dependencies(device = this.device) { return this.target.dependencies(device); }
}
