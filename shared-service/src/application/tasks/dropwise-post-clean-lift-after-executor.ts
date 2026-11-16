import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { dropwisePostCleanLiftAfterScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwisePostCleanLiftAfterExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export class DropwisePostCleanLiftAfterExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwisePostCleanLiftAfterScope); }
}
