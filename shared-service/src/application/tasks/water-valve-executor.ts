import type { ActionType } from "../../../../contracts/src/plan.js";
import { ValveExecutor } from "./valve-executor.js";
import { waterValveScope } from "./valve-executor-scope.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export class WaterValveExecutor extends ValveExecutor<ActionType.Water> {
  constructor(options: WaterValveExecutorOptions) { super(options, waterValveScope); }
}
