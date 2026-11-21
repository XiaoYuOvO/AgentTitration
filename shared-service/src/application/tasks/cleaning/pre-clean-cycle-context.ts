import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { AddPreCleanContext, requirePreClean as check } from "../../actions/pre-clean-context.js";
import { cleanLiftSourcesMatch } from "../../actions/clean-position.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

export type PreCleanCycleInput = CleanCycleInput;
export class PreCleanCycleContext extends CleanCycleContext<AddPreCleanContext> {
  static create(input: PreCleanCycleInput): PreCleanCycleContext {
    const context = AddPreCleanContext.create(input), { clean } = context;
    check(clean.stage === CleanStage.LiftAfter && clean.deadline_at === null && clean.cycle_index + 1 < clean.cycle_count && cleanLiftSourcesMatch(context));
    return new PreCleanCycleContext(context, input);
  }
}
