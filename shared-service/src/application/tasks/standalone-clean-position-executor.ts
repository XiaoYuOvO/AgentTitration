import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import { standaloneCleanPositionScope, standaloneCleanQueryScope } from "./position-executor-scope.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export class StandaloneCleanPositionExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanPositionScope); }
}
export class StandaloneCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanQueryScope); }
}
