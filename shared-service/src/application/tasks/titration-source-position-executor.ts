import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { titrationSourcePositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest, PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type TitrationSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;
export type TitrationSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;
export type TitrationSourcePositionQueryRequest = PositionQueryRequest<ActionType.Titrate>;
export class TitrationSourcePositionExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationSourcePositionScope); }
}
export class TitrationSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationSourcePositionScope); }
}
