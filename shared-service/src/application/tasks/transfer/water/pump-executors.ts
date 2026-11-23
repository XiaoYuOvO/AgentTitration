import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { waterPumpPolicy } from "./pump-execution-policy.js";
import { PumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";

export class WaterPumpExecutor extends PumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterPumpPolicy); }
}
