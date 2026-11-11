import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { postCleanDispenseValveScope } from "./valve-executor-scope.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export class PostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanDispenseValveScope); }
}
