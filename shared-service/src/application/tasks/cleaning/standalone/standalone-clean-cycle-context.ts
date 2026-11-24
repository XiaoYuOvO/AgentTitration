import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { cleanLiftSourcesMatch, StandaloneCleanContext, requireStandaloneClean as check } from "../../../actions/cleaning/index.js";
import { CleanCycleContext, type CleanCycleInput } from "../shared/index.js";

type State = Pick<StandaloneCleanContext, "definition" | "task" | "device" | "progress"> & Readonly<{ clean: StandaloneCleanContext["progress"] }>;
export class StandaloneCleanCycleContext extends CleanCycleContext<State> {
  static create(input: CleanCycleInput): StandaloneCleanCycleContext {
    const context = StandaloneCleanContext.create(input), progress = context.progress;
    check(progress.stage === CleanStage.PostLift && progress.deadline_at === null && progress.cycle_index + 1 < progress.cycle_count && cleanLiftSourcesMatch(context, context.syringeOnly));
    return new StandaloneCleanCycleContext(Object.freeze({ ...context, clean: progress }), input, context.syringeOnly);
  }
}
