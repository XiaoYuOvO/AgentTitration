import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { dropwisePostCleanIntakeValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type DropwisePostCleanIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwisePostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwisePostCleanIntakeValveScope); }
}
