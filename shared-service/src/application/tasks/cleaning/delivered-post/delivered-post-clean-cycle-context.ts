import { DeliveredPostCleanContext } from "../../../actions/cleaning/index.js";
import { CleanCycleContext, type CleanCycleInput } from "../shared/index.js";

export type DeliveredPostCleanCycleInput = CleanCycleInput;
export class DeliveredPostCleanCycleContext extends CleanCycleContext<DeliveredPostCleanContext> {
  static create(input: DeliveredPostCleanCycleInput): DeliveredPostCleanCycleContext {
    return new DeliveredPostCleanCycleContext(DeliveredPostCleanContext.createCycle(input), input);
  }
}
