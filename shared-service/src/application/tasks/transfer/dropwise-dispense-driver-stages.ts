import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { DropwiseDispenseContext } from "./dropwise-dispense-context.js";
import { DropwiseDispensePumpContext, DropwiseIntervalDecisionKind } from "./dropwise-dispense-pump-context.js";
import { waterDispenseStages } from "./water-dispense-stages.js";
import type { WaterDispenseServices, WaterDispenseStep } from "./water-dispense-stages.js";

type Services = WaterDispenseServices<ActionType.Dropwise>;
export type DropwiseDispenseStep = WaterDispenseStep | Readonly<{ waiting: true; deadline_at: string; remaining_ms: number }>;
abstract class Handler { abstract run(context: DropwiseDispenseContext, services: Services): Promise<DropwiseDispenseStep>; }
class IntervalPumpHandler extends Handler {
  override async run(context: DropwiseDispenseContext, services: Services): Promise<DropwiseDispenseStep> {
    const decision = DropwiseDispensePumpContext.inspectInterval(context, context.definition);
    if (decision.kind === DropwiseIntervalDecisionKind.Waiting) return { waiting: true, deadline_at: decision.deadline_at, remaining_ms: decision.remaining_ms };
    return waterDispenseStages[TransferStage.Pump].run(context, services);
  }
}
export const dropwiseDispenseStages: Readonly<Record<TransferStage, Handler>> = Object.freeze({
  [TransferStage.Lift]: waterDispenseStages[TransferStage.Lift], [TransferStage.Move]: waterDispenseStages[TransferStage.Move],
  [TransferStage.Lower]: waterDispenseStages[TransferStage.Lower], [TransferStage.Valve]: waterDispenseStages[TransferStage.Valve],
  [TransferStage.Pump]: new IntervalPumpHandler(), [TransferStage.LiftAfter]: waterDispenseStages[TransferStage.LiftAfter], [TransferStage.Done]: waterDispenseStages[TransferStage.Done],
});
