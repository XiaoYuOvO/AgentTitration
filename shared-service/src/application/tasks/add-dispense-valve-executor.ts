import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { addDispenseValveScope } from "./valve-executor-scope.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type AddDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;
export class AddDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, addDispenseValveScope); }
}
