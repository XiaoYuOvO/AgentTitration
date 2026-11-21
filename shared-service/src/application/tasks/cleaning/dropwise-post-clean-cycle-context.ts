import { DropwisePostCleanContext } from "../../actions/dropwise-post-clean-context.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

export type DropwisePostCleanCycleInput = CleanCycleInput;
export class DropwisePostCleanCycleContext extends CleanCycleContext<DropwisePostCleanContext> {
  static create(input: DropwisePostCleanCycleInput): DropwisePostCleanCycleContext {
    return new DropwisePostCleanCycleContext(DropwisePostCleanContext.createCycle(input), input);
  }
}
