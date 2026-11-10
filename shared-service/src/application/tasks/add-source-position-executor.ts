import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { addSourcePositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type AddSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type AddSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class AddSourcePositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addSourcePositionScope); }
}
