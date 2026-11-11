import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { postCleanIntakeValveScope } from "./valve-executor-scope.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export class PostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanIntakeValveScope); }
}
