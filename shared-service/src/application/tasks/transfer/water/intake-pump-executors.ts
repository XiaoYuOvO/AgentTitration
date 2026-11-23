import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { waterIntakePumpPolicy } from "./intake-pump-execution-policy.js";
import { IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";

export class WaterIntakePumpExecutor extends IntakePumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterIntakePumpPolicy); }
}
