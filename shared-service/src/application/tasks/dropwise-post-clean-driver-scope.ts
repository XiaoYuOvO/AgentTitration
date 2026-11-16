import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { DropwisePostCleanDriverOptions, DropwisePostCleanDriverRequest } from "./dropwise-post-clean-driver-execution.js";
import { DropwisePostCleanDriverContext } from "./dropwise-post-clean-driver-context.js";
import { dropwisePostCleanStages } from "./dropwise-post-clean-driver-stages.js";
import { DropwisePostCleanPositionExecutor, DropwisePostCleanPositionQueryExecutor } from "./dropwise-post-clean-position-executor.js";
import { DropwisePostCleanLiftAfterExecutor } from "./dropwise-post-clean-lift-after-executor.js";
import { DropwisePostCleanIntakeValveExecutor } from "./dropwise-post-clean-intake-valve-executor.js";
import { DropwisePostCleanDispenseValveExecutor } from "./dropwise-post-clean-dispense-valve-executor.js";
import { DropwisePostCleanIntakePumpExecutor } from "./dropwise-post-clean-intake-pump-executor.js";
import { DropwisePostCleanParallelPumpExecutor } from "./dropwise-post-clean-parallel-pump-executor.js";
import { DropwisePostCleanWaitExecutor } from "./dropwise-post-clean-wait-executor.js";

export class DropwisePostCleanDriverScope extends CleanDriverScope<ActionType.Dropwise> {
  override readonly stages = dropwisePostCleanStages;
  override initial(options: DropwisePostCleanDriverOptions, request: DropwisePostCleanDriverRequest, fixed?: ValidatedTaskDefinition) { return DropwisePostCleanDriverContext.initial(options, request, fixed); }
  override read(options: DropwisePostCleanDriverOptions, request: DropwisePostCleanDriverRequest, fixed: ValidatedTaskDefinition) { return DropwisePostCleanDriverContext.read(options, request, fixed); }
  override executors(options: DropwisePostCleanDriverOptions) {
    const position = new DropwisePostCleanPositionExecutor(options);
    return { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.LiftAfter]: new DropwisePostCleanLiftAfterExecutor(options) }), query: new DropwisePostCleanPositionQueryExecutor(options),
      intakeValve: new DropwisePostCleanIntakeValveExecutor(options), dispenseValve: new DropwisePostCleanDispenseValveExecutor(options),
      intake: new DropwisePostCleanIntakePumpExecutor(options), parallel: new DropwisePostCleanParallelPumpExecutor(options), wait: new DropwisePostCleanWaitExecutor(options) };
  }
}
