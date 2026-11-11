import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { addIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type AddIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;
export class AddIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addIntakePumpScope); }
}
