import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { dropwisePostCleanIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type DropwisePostCleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise>;
export class DropwisePostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwisePostCleanIntakePumpScope); }
}
