import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { dropwiseTargetPositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest, PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwiseTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export type DropwiseTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;
export type DropwiseTargetPositionQueryRequest = PositionQueryRequest<ActionType.Dropwise>;
export class DropwiseTargetPositionExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseTargetPositionScope); }
}
export class DropwiseTargetPositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseTargetPositionScope); }
}
