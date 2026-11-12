import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";

export class StandaloneCleanParallelContext {
  private constructor(private readonly base: StandaloneCleanContext) { Object.freeze(this); }
  get definition() { return this.base.definition; }
  get task() { return this.base.task; }
  get device() { return this.base.device; }
  get progress() { return this.base.progress; }
  get clean() { return this.base.progress; }
  static create(input: StandaloneCleanInput): StandaloneCleanParallelContext {
    const context = StandaloneCleanContext.create(input), progress = context.progress;
    check(progress.stage === CleanStage.ParallelDispense && progress.cycle_index === 0 && progress.deadline_at === null);
    return new StandaloneCleanParallelContext(context);
  }
}
