import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { cleanLiftSourcesMatch } from "../../actions/clean-position.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "../../actions/standalone-clean-context.js";
import { CleanCycleContext } from "./clean-cycle-context.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";

type State = Pick<StandaloneCleanContext, "definition" | "task" | "device" | "progress"> & Readonly<{ clean: StandaloneCleanContext["progress"] }>;
export class StandaloneCleanCycleContext extends CleanCycleContext<State> {
  static create(input: CleanCycleInput): StandaloneCleanCycleContext {
    const context = StandaloneCleanContext.create(input), progress = context.progress;
    check(progress.stage === CleanStage.LiftAfter && progress.deadline_at === null && progress.cycle_index + 1 < progress.cycle_count && cleanLiftSourcesMatch(context));
    return new StandaloneCleanCycleContext(Object.freeze({ ...context, clean: progress }), input);
  }
}
