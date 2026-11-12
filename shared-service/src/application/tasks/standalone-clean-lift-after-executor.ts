import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { standaloneCleanLiftAfterScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class StandaloneCleanLiftAfterExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanLiftAfterScope); }
}
