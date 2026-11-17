import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { titrationIntakeLiftScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type TitrationIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;
export type TitrationIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;
export class TitrationIntakeLiftExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationIntakeLiftScope); }
}
