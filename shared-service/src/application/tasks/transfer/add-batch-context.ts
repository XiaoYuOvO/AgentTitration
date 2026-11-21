import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddDispenseLiftContext } from "../../actions/add-dispense-lift.js";
import type { AddTargetInput } from "../../actions/add-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { AddIntakeError, AddIntakeErrorCode as Code, requireAddIntake as check } from "./add-intake-context.js";

export type AddBatchInput = AddTargetInput & Readonly<{ now_ms: number }>;
function completedBatch(input: AddBatchInput): AddDispenseLiftContext {
  try { return AddDispenseLiftContext.createDone(input); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new AddIntakeError(Code.InvalidState); throw cause; }
}
function ready(context: AddDispenseLiftContext): void {
  check(context.preconditionFailure() === null, Code.PreconditionFailed);
  const device = context.device.value, pump = device.resources.SYRINGE, capability = device.capabilities.SYRINGE;
  check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value, Code.PreconditionFailed);
  const target = context.definition.resolvePosition(context.request);
  check(isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isAxisAtPosition(context.device, DeviceResource.Z, 0), Code.PreconditionFailed);
  check(pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
    && capability.knowledge === StateCertainty.Known && capability.value && context.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion, Code.PreconditionFailed);
}
export class AddBatchContext {
  private constructor(readonly completed: AddDispenseLiftContext, readonly post_clean_count: number, readonly remaining: bigint,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: AddBatchInput): AddBatchContext {
    const context = completedBatch(input); ready(context);
    const action = context.definition.plan.move_list[context.progress.action_index]; check(action?.action === ActionType.Add);
    const remaining = BigInt(context.progress.total_steps) - BigInt(context.progress.delivered_steps);
    const date = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()));
    return new AddBatchContext(context, remaining === 0n ? action.post_clean_count ?? 0 : 0, remaining, input.now_ms, date.toISOString());
  }
}
