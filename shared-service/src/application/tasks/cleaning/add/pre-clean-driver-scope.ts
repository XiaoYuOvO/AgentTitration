import { AddPreCleanContext } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { addPausedCleanBoundary } from "./add-clean-boundary.js";
import { CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { CleanSyringeDispenseExecutor, CleanDriverScope, type CleanDriverOptions, type CleanDriverRequest } from "../shared/index.js";
import { preCleanStages } from "./pre-clean-driver-stages.js";
import { PreCleanDriverContext } from "./pre-clean-driver-context.js";
import { CleanPositionExecutor, CleanPositionQueryExecutor } from "./position-executors.js";
import { CleanValveExecutor } from "./valve-executors.js";
import { CleanIntakePumpExecutor } from "./intake-pump-executors.js";
import { CleanParallelPumpExecutor } from "./pre-clean-parallel-pump-executor.js";
import { CleanWaitExecutor } from "./pre-clean-wait-executor.js";

export class PreCleanDriverScope extends CleanDriverScope {
  override readonly pausedBoundary = addPausedCleanBoundary;
  override readonly stages = preCleanStages;
  override initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition) { return PreCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition) { return PreCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new CleanPositionExecutor(options), valve = new CleanValveExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position, [CleanStage.PostLift]: position }),
      query: new CleanPositionQueryExecutor(options), intakeValve: valve, dispenseValve: valve,
      intake: new CleanIntakePumpExecutor(options), singleDispense: new CleanSyringeDispenseExecutor<ActionType.Add>(options, CleanStrategy.Pre, AddPreCleanContext.create),
      parallel: new CleanParallelPumpExecutor(options), wait: new CleanWaitExecutor(options) };
  }
}
