import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { addDispenseLiftScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type AddDispenseLiftExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type AddDispenseLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class AddDispenseLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addDispenseLiftScope); }
}
