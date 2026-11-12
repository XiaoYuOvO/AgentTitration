import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { standaloneCleanIntakeValveScope } from "./valve-executor-scope.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export class StandaloneCleanIntakeValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanIntakeValveScope); }
}
