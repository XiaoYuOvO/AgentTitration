import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import { CleanPositionStageHandler, createCleanStages } from "./clean-driver-stages.js";
import { PreCleanDriverContext } from "./pre-clean-driver-context.js";
import { CleanPositionExecutor } from "./clean-position-executor.js";
import { CleanPositionQueryExecutor } from "./clean-position-query-executor.js";
import { CleanValveExecutor } from "./clean-valve-executor.js";
import { CleanIntakePumpExecutor } from "./clean-intake-pump-executor.js";
import { CleanParallelPumpExecutor } from "./clean-parallel-pump-executor.js";
import { CleanWaitExecutor } from "./clean-wait-executor.js";

const stages = createCleanStages(new CleanPositionStageHandler());
export class PreCleanDriverScope extends CleanDriverScope {
  override readonly stages = stages;
  override initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition) { return PreCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition) { return PreCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new CleanPositionExecutor(options), valve = new CleanValveExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position, [CleanStage.LiftAfter]: position }),
      query: new CleanPositionQueryExecutor(options), intakeValve: valve, dispenseValve: valve,
      intake: new CleanIntakePumpExecutor(options), parallel: new CleanParallelPumpExecutor(options), wait: new CleanWaitExecutor(options) };
  }
}
