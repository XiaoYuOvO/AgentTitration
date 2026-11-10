import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { preCleanIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type CleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;
export class CleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, preCleanIntakePumpScope); }
}
