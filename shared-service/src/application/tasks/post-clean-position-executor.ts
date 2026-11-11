import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { postCleanPositionScope, postCleanQueryScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class PostCleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPositionScope); }
}
export class PostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanQueryScope); }
}
