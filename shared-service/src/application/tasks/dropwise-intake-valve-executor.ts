import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { dropwiseIntakeValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type DropwiseIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwiseIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseIntakeValveScope); }
}
