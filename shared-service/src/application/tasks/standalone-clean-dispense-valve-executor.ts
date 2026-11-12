import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { standaloneCleanDispenseValveScope } from "./valve-executor-scope.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export class StandaloneCleanDispenseValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanDispenseValveScope); }
}
