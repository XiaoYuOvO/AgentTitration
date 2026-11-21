import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { CleanDriverScope } from "./clean-driver-scope.js";
import type { DropwisePostCleanDriverOptions, DropwisePostCleanDriverRequest } from "./dropwise-post-clean-driver-execution.js";
import { DropwisePostCleanDriverContext } from "./dropwise-post-clean-driver-context.js";
import { dropwisePostCleanStages } from "./dropwise-post-clean-driver-stages.js";
import { DropwisePostCleanPositionExecutor, DropwisePostCleanPositionQueryExecutor } from "../primitives/position-executors.js";
import { DropwisePostCleanLiftAfterExecutor } from "../primitives/position-executors.js";
import { DropwisePostCleanIntakeValveExecutor } from "../primitives/valve-executors.js";
import { DropwisePostCleanDispenseValveExecutor } from "../primitives/valve-executors.js";
import { DropwisePostCleanIntakePumpExecutor } from "../primitives/intake-pump-executors.js";
import { DropwisePostCleanParallelPumpExecutor } from "./clean-parallel-executors.js";
import { DropwisePostCleanWaitExecutor } from "./clean-wait-executors.js";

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
