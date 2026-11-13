import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { dropwiseIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type DropwiseIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise>;
export class DropwiseIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseIntakePumpScope); }
}
