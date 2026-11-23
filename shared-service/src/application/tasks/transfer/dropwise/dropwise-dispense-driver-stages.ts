import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { DropwiseDispenseContext } from "./dropwise-dispense-context.js";
import { DropwiseIntervalDecisionKind } from "./dropwise-dispense-pump-context.js";
import { dispenseStages, type DispenseServices, type DispenseStep } from "../shared/index.js";

type Services = DispenseServices<ActionType.Dropwise>;
export type DropwiseDispenseStep = DispenseStep | Readonly<{ waiting: true; deadline_at: string; remaining_ms: number }>;
abstract class Handler { abstract run(context: DropwiseDispenseContext, services: Services): Promise<DropwiseDispenseStep>; }
class IntervalPumpHandler extends Handler {
  override async run(context: DropwiseDispenseContext, services: Services): Promise<DropwiseDispenseStep> {
    const decision = context.intervalDecision();
    if (decision.kind === DropwiseIntervalDecisionKind.Waiting) return { waiting: true, deadline_at: decision.deadline_at, remaining_ms: decision.remaining_ms };
    return dispenseStages[TransferStage.Pump].run(context, services);
  }
}
export const dropwiseDispenseStages: Readonly<Record<TransferStage, Handler>> = Object.freeze({
  [TransferStage.Lift]: dispenseStages[TransferStage.Lift], [TransferStage.Move]: dispenseStages[TransferStage.Move],
  [TransferStage.Lower]: dispenseStages[TransferStage.Lower], [TransferStage.Valve]: dispenseStages[TransferStage.Valve],
  [TransferStage.Pump]: new IntervalPumpHandler(), [TransferStage.PostLift]: dispenseStages[TransferStage.PostLift], [TransferStage.Done]: dispenseStages[TransferStage.Done],
});
