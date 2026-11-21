import { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

export type DeliveredPostCleanCycleInput = CleanCycleInput;
export class DeliveredPostCleanCycleContext extends CleanCycleContext<DeliveredPostCleanContext> {
  static create(input: DeliveredPostCleanCycleInput): DeliveredPostCleanCycleContext {
    return new DeliveredPostCleanCycleContext(DeliveredPostCleanContext.createCycle(input), input);
  }
}
