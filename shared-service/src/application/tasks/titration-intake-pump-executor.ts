import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { titrationIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type TitrationIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Titrate>;
export class TitrationIntakePumpExecutor extends IntakePumpExecutor<ActionType.Titrate> {
  constructor(options: WaterPumpExecutorOptions) { super(options, titrationIntakePumpScope); }
}
