import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import { PostCleanDriverContext } from "./post-clean-driver-context.js";
import { postCleanStages } from "./post-clean-driver-stages.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "../primitives/position-executors.js";
import { PostCleanLiftAfterExecutor } from "../primitives/position-executors.js";
import { PostCleanIntakeValveExecutor } from "../primitives/valve-executors.js";
import { PostCleanDispenseValveExecutor } from "../primitives/valve-executors.js";
import { PostCleanIntakePumpExecutor } from "../primitives/intake-pump-executors.js";
import { PostCleanParallelPumpExecutor } from "./clean-parallel-executors.js";
import { PostCleanWaitExecutor } from "./clean-wait-executors.js";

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
