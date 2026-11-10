import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { waterIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export class WaterIntakePumpExecutor extends IntakePumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterIntakePumpScope); }
}
