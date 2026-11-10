import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { waterPositionScope } from "./position-executor-scope.js";
import type { PositionQueryRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type WaterPositionQueryRequest = PositionQueryRequest<ActionType.Water>;
export class WaterPositionQueryExecutor extends PositionQueryExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionScope); }
}
