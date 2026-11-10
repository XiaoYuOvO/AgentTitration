import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { preCleanValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type CleanValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;
export class CleanValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, preCleanValveScope); }
}
