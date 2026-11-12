import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { CleanDriverOptions } from "./clean-driver-execution.js";
import type { StandaloneCleanDriverRequest } from "./standalone-clean-driver-execution.js";
import { StandaloneCleanDriverContext } from "./standalone-clean-driver-context.js";
import { standaloneCleanStages } from "./standalone-clean-driver-stages.js";
import { StandaloneCleanPositionExecutor, StandaloneCleanPositionQueryExecutor } from "./standalone-clean-position-executor.js";
import { StandaloneCleanLiftAfterExecutor } from "./standalone-clean-lift-after-executor.js";
import { StandaloneCleanIntakeValveExecutor } from "./standalone-clean-intake-valve-executor.js";
import { StandaloneCleanDispenseValveExecutor } from "./standalone-clean-dispense-valve-executor.js";
import { StandaloneCleanIntakePumpExecutor } from "./standalone-clean-intake-pump-executor.js";
import { StandaloneCleanParallelPumpExecutor } from "./standalone-clean-parallel-pump-executor.js";
import { StandaloneCleanWaitExecutor } from "./standalone-clean-wait-executor.js";

export class StandaloneCleanDriverScope extends CleanDriverScope<ActionType.Clean> {
  override readonly stages = standaloneCleanStages;
  override initial(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed?: ValidatedTaskDefinition) { return StandaloneCleanDriverContext.initial(options, request, fixed); }
  override read(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed: ValidatedTaskDefinition) { return StandaloneCleanDriverContext.read(options, request, fixed); }
  override executors(options: CleanDriverOptions) {
    const position = new StandaloneCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.LiftAfter]: new StandaloneCleanLiftAfterExecutor(options) }), query: new StandaloneCleanPositionQueryExecutor(options),
      intakeValve: new StandaloneCleanIntakeValveExecutor(options), dispenseValve: new StandaloneCleanDispenseValveExecutor(options),
      intake: new StandaloneCleanIntakePumpExecutor(options), parallel: new StandaloneCleanParallelPumpExecutor(options), wait: new StandaloneCleanWaitExecutor(options) };
  }
}
