import { AddPostCleanContext } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { addPausedCleanBoundary } from "./add-clean-boundary.js";
import { CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { CleanSyringeDispenseExecutor, CleanDriverScope, type CleanDriverOptions, type CleanDriverRequest } from "../shared/index.js";
import { PostCleanDriverContext } from "./post-clean-driver-context.js";
import { postCleanStages } from "./post-clean-driver-stages.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor, PostCleanPostLiftExecutor } from "./position-executors.js";
import { PostCleanIntakeValveExecutor, PostCleanDispenseValveExecutor } from "./valve-executors.js";
import { PostCleanIntakePumpExecutor } from "./intake-pump-executors.js";
import { PostCleanParallelPumpExecutor } from "./clean-parallel-executors.js";
import { PostCleanWaitExecutor } from "./clean-wait-executors.js";

export class PostCleanDriverScope extends CleanDriverScope {
  override readonly pausedBoundary = addPausedCleanBoundary;
  override readonly stages = postCleanStages;
  override initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition) { return PostCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition) { return PostCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new PostCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.PostLift]: new PostCleanPostLiftExecutor(options) }), query: new PostCleanPositionQueryExecutor(options),
      intakeValve: new PostCleanIntakeValveExecutor(options), dispenseValve: new PostCleanDispenseValveExecutor(options),
      intake: new PostCleanIntakePumpExecutor(options), singleDispense: new CleanSyringeDispenseExecutor<ActionType.Add>(options, CleanStrategy.Post, AddPostCleanContext.createParallel),
      parallel: new PostCleanParallelPumpExecutor(options), wait: new PostCleanWaitExecutor(options) };
  }
}
