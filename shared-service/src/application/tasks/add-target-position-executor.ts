import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { addTargetPositionScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type AddTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type AddTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class AddTargetPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addTargetPositionScope); }
}
