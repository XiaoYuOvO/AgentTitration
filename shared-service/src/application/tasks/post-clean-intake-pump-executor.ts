import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { postCleanIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export class PostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, postCleanIntakePumpScope); }
}
