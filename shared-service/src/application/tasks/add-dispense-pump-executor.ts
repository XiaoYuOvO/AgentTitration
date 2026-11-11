import type { ActionType } from "../../../../contracts/src/plan.js";
import { PumpExecutor } from "./pump-executor.js";
import { addDispensePumpScope } from "./pump-executor-scope.js";
import type { PumpExecutionRequest } from "./pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type AddDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Add>;
export class AddDispensePumpExecutor extends PumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addDispensePumpScope); }
}
