import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { AddPreCleanContext, requirePreClean as check, cleanLiftSourcesMatch } from "../../../actions/cleaning/index.js";
import { CleanCycleContext, type CleanCycleInput } from "../shared/index.js";

export type PreCleanCycleInput = CleanCycleInput;
export class PreCleanCycleContext extends CleanCycleContext<AddPreCleanContext> {
  static create(input: PreCleanCycleInput): PreCleanCycleContext {
    const context = AddPreCleanContext.create(input), { clean } = context;
    check(clean.stage === CleanStage.PostLift && clean.deadline_at === null && clean.cycle_index + 1 < clean.cycle_count && cleanLiftSourcesMatch(context));
    return new PreCleanCycleContext(context, input);
  }
}
