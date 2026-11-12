import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { shakePositionScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class ShakePositionExecutor extends PositionExecutor<ActionType.Shake> {
  constructor(options: WaterPositionExecutorOptions) { super(options, shakePositionScope); }
}
