import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import { PostCleanDriverContext } from "./post-clean-driver-context.js";
import { postCleanStages } from "./post-clean-driver-stages.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "./post-clean-position-executor.js";
import { PostCleanLiftAfterExecutor } from "./post-clean-lift-after-executor.js";
import { PostCleanIntakeValveExecutor } from "./post-clean-intake-valve-executor.js";
import { PostCleanDispenseValveExecutor } from "./post-clean-dispense-valve-executor.js";
import { PostCleanIntakePumpExecutor } from "./post-clean-intake-pump-executor.js";
import { PostCleanParallelPumpExecutor } from "./post-clean-parallel-pump-executor.js";
import { PostCleanWaitExecutor } from "./post-clean-wait-executor.js";

export class PostCleanDriverScope extends CleanDriverScope {
  override readonly stages = postCleanStages;
  override initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition) { return PostCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition) { return PostCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new PostCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.LiftAfter]: new PostCleanLiftAfterExecutor(options) }), query: new PostCleanPositionQueryExecutor(options),
      intakeValve: new PostCleanIntakeValveExecutor(options), dispenseValve: new PostCleanDispenseValveExecutor(options),
      intake: new PostCleanIntakePumpExecutor(options), parallel: new PostCleanParallelPumpExecutor(options), wait: new PostCleanWaitExecutor(options) };
  }
}
