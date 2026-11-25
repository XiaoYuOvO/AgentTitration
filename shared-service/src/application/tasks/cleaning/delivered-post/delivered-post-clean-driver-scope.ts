import { DeliveredPostCleanContext } from "../../../actions/cleaning/index.js";
import { dropwisePausedCleanBoundary } from "./dropwise-clean-boundary.js";
import { CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { CleanSyringeDispenseExecutor, CleanDriverScope, type CleanDriverOptions as DeliveredPostCleanDriverOptions } from "../shared/index.js";
import type { DeliveredPostCleanDriverRequest } from "./delivered-post-clean-driver-execution.js";
import { DeliveredPostCleanDriverContext } from "./delivered-post-clean-driver-context.js";
import { deliveredPostCleanStages } from "./delivered-post-clean-driver-stages.js";
import {
  DeliveredPostCleanPositionExecutor, DeliveredPostCleanPositionQueryExecutor,
  DeliveredPostCleanPostLiftExecutor,
} from "./position-executors.js";
import { DeliveredPostCleanIntakeValveExecutor, DeliveredPostCleanDispenseValveExecutor } from "./valve-executors.js";
import { DeliveredPostCleanIntakePumpExecutor } from "./intake-pump-executors.js";
import { DeliveredPostCleanParallelPumpExecutor } from "./clean-parallel-executors.js";
import { DeliveredPostCleanWaitExecutor } from "./clean-wait-executors.js";

export class DeliveredPostCleanDriverScope extends CleanDriverScope<ActionType.Dropwise | ActionType.Titrate> {
  override readonly pausedBoundary = dropwisePausedCleanBoundary;
  override readonly stages = deliveredPostCleanStages;
  override initial(options: DeliveredPostCleanDriverOptions, request: DeliveredPostCleanDriverRequest, fixed?: ValidatedTaskDefinition) { return DeliveredPostCleanDriverContext.initial(options, request, fixed); }
  override read(options: DeliveredPostCleanDriverOptions, request: DeliveredPostCleanDriverRequest, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanDriverContext.read(options, request, fixed); }
  override executors(options: DeliveredPostCleanDriverOptions) {
    const position = new DeliveredPostCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.PostLift]: new DeliveredPostCleanPostLiftExecutor(options) }), query: new DeliveredPostCleanPositionQueryExecutor(options),
      intakeValve: new DeliveredPostCleanIntakeValveExecutor(options), dispenseValve: new DeliveredPostCleanDispenseValveExecutor(options),
      intake: new DeliveredPostCleanIntakePumpExecutor(options), singleDispense: new CleanSyringeDispenseExecutor<ActionType.Dropwise | ActionType.Titrate>(options, CleanStrategy.Post, DeliveredPostCleanContext.createParallel),
      parallel: new DeliveredPostCleanParallelPumpExecutor(options), wait: new DeliveredPostCleanWaitExecutor(options) };
  }
}
