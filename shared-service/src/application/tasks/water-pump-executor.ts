import type { ActionType } from "../../../../contracts/src/plan.js";
import { PumpExecutor } from "./pump-executor.js";
import { waterPumpScope } from "./pump-executor-scope.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export class WaterPumpExecutor extends PumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterPumpScope); }
}
