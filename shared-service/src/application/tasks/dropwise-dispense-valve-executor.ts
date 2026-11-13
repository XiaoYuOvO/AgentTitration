import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { dropwiseDispenseValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type DropwiseDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwiseDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseDispenseValveScope); }
}
