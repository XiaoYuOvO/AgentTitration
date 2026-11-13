import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { dropwiseDispenseLiftScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwiseDispenseLiftExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export type DropwiseDispenseLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;
export class DropwiseDispenseLiftExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseDispenseLiftScope); }
}
