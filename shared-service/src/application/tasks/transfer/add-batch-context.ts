import { batchPositionReady } from "../core/transfer-device-readiness.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddDispenseLiftContext } from "../../actions/add-dispense-lift.js";
import type { AddTargetInput } from "../../actions/add-target-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import { AddIntakeError, AddIntakeErrorCode as Code, requireAddIntake as check } from "./add-intake-context.js";

export type AddBatchInput = AddTargetInput & Readonly<{ now_ms: number }>;
function completedBatch(input: AddBatchInput): AddDispenseLiftContext {
  try { return AddDispenseLiftContext.createDone(input); }
  catch (cause) { if (cause instanceof TransferPositionError) throw new AddIntakeError(Code.InvalidState); throw cause; }
}
function ready(context: AddDispenseLiftContext): void {
  check(batchPositionReady(context), Code.PreconditionFailed);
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
