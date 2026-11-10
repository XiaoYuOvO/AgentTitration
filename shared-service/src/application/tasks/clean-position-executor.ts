import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { preCleanPositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type CleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type CleanPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class CleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionScope); }
}
