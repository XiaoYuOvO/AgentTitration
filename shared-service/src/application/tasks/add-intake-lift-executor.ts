import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { addIntakeLiftScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type AddIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type AddIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class AddIntakeLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addIntakeLiftScope); }
}
