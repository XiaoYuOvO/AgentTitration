import { DeviceResource } from "../../../../../contracts/src/device.js";
import type { AddDispenseLiftContext } from "../../actions/add/index.js";
import type { DropwiseDispenseLiftContext } from "../../actions/dropwise/index.js";
import { isAxisAtPosition, isZReadyForLateralTravel, armedAndIdle, pumpMotionReady } from "../../actions/transfer/index.js";

export function batchPositionReady(context: AddDispenseLiftContext | DropwiseDispenseLiftContext) {
  if (context.preconditionFailure() !== null || !armedAndIdle(context.device)) return false;
  const target = context.definition.resolvePosition(context.request);
  return isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isZReadyForLateralTravel(context.device, context.definition.snapshot) && pumpMotionReady(context.device, context.definition, DeviceResource.Syringe);
}
