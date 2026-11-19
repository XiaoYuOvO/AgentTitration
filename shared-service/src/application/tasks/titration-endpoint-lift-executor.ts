import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { titrationEndpointLiftScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class TitrationEndpointLiftExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationEndpointLiftScope); }
}
