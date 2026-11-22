import { batchPositionReady } from "../core/transfer-device-readiness.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { DropwiseDispenseLiftContext } from "../../actions/dropwise-dispense-lift.js";
import type { DropwiseTargetInput } from "../../actions/dropwise-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code, requireDropwiseIntake as check } from "./dropwise-intake-context.js";

export type DropwiseBatchInput = DropwiseTargetInput & Readonly<{ now_ms: number }>;
function completedBatch(input: DropwiseBatchInput): DropwiseDispenseLiftContext {
  try { return DropwiseDispenseLiftContext.createDone(input); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new DropwiseIntakeError(Code.InvalidState); throw cause; }
}
function ready(context: DropwiseDispenseLiftContext): void {
  check(batchPositionReady(context), Code.PreconditionFailed);
  const pump = context.device.value.resources.SYRINGE, profile = context.definition.snapshot.resource_profiles.SYRINGE;
  check(pump.position.knowledge === StateCertainty.Known && pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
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
