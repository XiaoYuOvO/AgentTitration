import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { dropwiseSourcePositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest, PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwiseSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export type DropwiseSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;
export type DropwiseSourcePositionQueryRequest = PositionQueryRequest<ActionType.Dropwise>;
export class DropwiseSourcePositionExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseSourcePositionScope); }
}
export class DropwiseSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseSourcePositionScope); }
}
