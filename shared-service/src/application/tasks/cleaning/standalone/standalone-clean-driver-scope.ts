import { StandaloneCleanParallelContext } from "../../../actions/cleaning/index.js";
import { cleanPausedBoundary } from "./standalone-clean-task-control.js";
import { CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { CleanSyringeDispenseExecutor, CleanDriverScope, type CleanDriverOptions } from "../shared/index.js";
import type { StandaloneCleanDriverRequest } from "./standalone-clean-driver-execution.js";
import { StandaloneCleanDriverContext } from "./standalone-clean-driver-context.js";
import { standaloneCleanStages } from "./standalone-clean-driver-stages.js";
import {
  StandaloneCleanPositionExecutor, StandaloneCleanPositionQueryExecutor, StandaloneCleanPostLiftExecutor,
} from "./position-executors.js";
import { StandaloneCleanIntakeValveExecutor, StandaloneCleanDispenseValveExecutor } from "./valve-executors.js";
import { StandaloneCleanIntakePumpExecutor } from "./intake-pump-executors.js";
import { StandaloneCleanParallelPumpExecutor } from "./clean-parallel-executors.js";
import { StandaloneCleanWaitExecutor } from "./clean-wait-executors.js";

export class StandaloneCleanDriverScope extends CleanDriverScope<ActionType.Clean> {
  override readonly pausedBoundary = cleanPausedBoundary;
  override readonly stages = standaloneCleanStages;
  override initial(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed?: ValidatedTaskDefinition) { return StandaloneCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed: ValidatedTaskDefinition) { return StandaloneCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new StandaloneCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.PostLift]: new StandaloneCleanPostLiftExecutor(options) }), query: new StandaloneCleanPositionQueryExecutor(options),
      intakeValve: new StandaloneCleanIntakeValveExecutor(options), dispenseValve: new StandaloneCleanDispenseValveExecutor(options),
      intake: new StandaloneCleanIntakePumpExecutor(options), singleDispense: new CleanSyringeDispenseExecutor<ActionType.Clean>(options, CleanStrategy.Standalone, StandaloneCleanParallelContext.create),
      parallel: new StandaloneCleanParallelPumpExecutor(options), wait: new StandaloneCleanWaitExecutor(options) };
  }
}
