import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { dropwisePostCleanDispenseValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type DropwisePostCleanDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwisePostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwisePostCleanDispenseValveScope); }
}
