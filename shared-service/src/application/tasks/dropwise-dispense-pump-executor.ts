import type { ActionType } from "../../../../contracts/src/plan.js";
import { PumpExecutor } from "./pump-executor.js";
import { dropwiseDispensePumpScope } from "./pump-executor-scope.js";
import type { PumpExecutionRequest } from "./pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type DropwiseDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Dropwise>;
export class DropwiseDispensePumpExecutor extends PumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseDispensePumpScope); }
}
