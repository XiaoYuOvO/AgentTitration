import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { titrationTargetPositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest, PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type TitrationTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;
export type TitrationTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;
export type TitrationTargetPositionQueryRequest = PositionQueryRequest<ActionType.Titrate>;
export class TitrationTargetPositionExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationTargetPositionScope); }
}
export class TitrationTargetPositionQueryExecutor extends PositionQueryExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationTargetPositionScope); }
}
