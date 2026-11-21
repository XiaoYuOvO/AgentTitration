import { CommunicationState, MotionMode, ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { DropwiseDispenseLiftContext } from "../../actions/dropwise-dispense-lift.js";
import type { DropwiseTargetInput } from "../../actions/dropwise-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { isAxisAtPosition } from "../../actions/valve-context-support.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

export type DropwiseBatchInput = DropwiseTargetInput & Readonly<{ now_ms: number }>;
function completedBatch(input: DropwiseBatchInput): DropwiseDispenseLiftContext {
  try { return DropwiseDispenseLiftContext.createDone(input); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new DropwiseIntakeError(Code.InvalidState); throw cause; }
}
function ready(context: DropwiseDispenseLiftContext): void {
  check(context.preconditionFailure() === null, Code.PreconditionFailed);
  const device = context.device.value, pump = device.resources.SYRINGE, capability = device.capabilities.SYRINGE, profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.mode === MotionMode.Idle
    && device.armed.knowledge === StateCertainty.Known && device.armed.value, Code.PreconditionFailed);
  const target = context.definition.resolvePosition(context.request);
  check(isAxisAtPosition(context.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(context.device, DeviceResource.Y, target.y_steps)
    && isAxisAtPosition(context.device, DeviceResource.Z, 0), Code.PreconditionFailed);
  check(pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && capability.knowledge === StateCertainty.Known
    && capability.value && profile.capabilities.motion && pump.position.knowledge === StateCertainty.Known
    && pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
}
export class DropwiseBatchContext {
  private constructor(readonly completed: DropwiseDispenseLiftContext, readonly post_clean_count: number, readonly remaining: bigint,
    readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  static create(input: DropwiseBatchInput): DropwiseBatchContext {
    const context = completedBatch(input); ready(context);
    const action = context.definition.plan.move_list[context.progress.action_index]; check(action?.action === ActionType.Dropwise);
    const remaining = BigInt(context.progress.total_steps) - BigInt(context.progress.delivered_steps), value = context.task.value, date = new Date(input.now_ms);
    check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()) && value.started_at !== null);
    check(Date.parse(value.created_at) <= Date.parse(value.started_at) && Date.parse(value.started_at) <= Date.parse(value.updated_at) && Date.parse(value.updated_at) <= input.now_ms);
    return new DropwiseBatchContext(context, remaining === 0n ? action.post_clean_count ?? 0 : 0, remaining, input.now_ms, date.toISOString());
  }
}
