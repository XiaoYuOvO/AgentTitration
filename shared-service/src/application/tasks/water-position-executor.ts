import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { waterPositionScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class WaterPositionExecutor extends PositionExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionScope); }
}
