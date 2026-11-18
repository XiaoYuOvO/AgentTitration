import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { titrationDispenseValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type TitrationDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Titrate>;
export class TitrationDispenseValveExecutor extends ValveExecutor<ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, titrationDispenseValveScope); }
}
