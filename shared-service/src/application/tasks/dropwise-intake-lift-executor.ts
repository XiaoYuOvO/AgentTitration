import type { ActionType } from "../../../../contracts/src/plan.js";
import { PositionExecutor } from "./position-executor.js";
import { dropwiseIntakeLiftScope } from "./position-executor-scope.js";
import type { PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

export type DropwiseIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;
export type DropwiseIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;
export class DropwiseIntakeLiftExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseIntakeLiftScope); }
}
