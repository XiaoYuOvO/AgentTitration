import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { addSourcePositionScope } from "./position-executor-scope.js";
import type { PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type AddSourcePositionQueryRequest = PositionQueryRequest<ActionType.Add>;
export class AddSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addSourcePositionScope); }
}
