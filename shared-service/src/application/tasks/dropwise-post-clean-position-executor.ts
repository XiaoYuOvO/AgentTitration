import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { dropwisePostCleanPositionScope, dropwisePostCleanQueryScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest, PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwisePostCleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export type DropwisePostCleanPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;
export type DropwisePostCleanPositionQueryRequest = PositionQueryRequest<ActionType.Dropwise>;
export class DropwisePostCleanPositionExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwisePostCleanPositionScope); }
}
export class DropwisePostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwisePostCleanQueryScope); }
}
