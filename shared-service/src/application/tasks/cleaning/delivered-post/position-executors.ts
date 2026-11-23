import type { ActionType } from "../../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, PositionExecutor, type WaterPositionExecutorOptions,
  type PositionAdvanceRequest, type PositionQueryRequest, PositionQueryExecutor,
} from "../../primitives/index.js";
import {
  deliveredPostCleanPostLiftPolicy, deliveredPostCleanPositionPolicy, deliveredPostCleanQueryPolicy,
} from "./position-execution-policy.js";

export type DeliveredPostCleanPostLiftExecutionRequest = PositionExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanPostLiftExecutor extends PositionExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, deliveredPostCleanPostLiftPolicy); }
}

export type DeliveredPostCleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export type DeliveredPostCleanPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise | ActionType.Titrate>;

export type DeliveredPostCleanPositionQueryRequest = PositionQueryRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanPositionExecutor extends PositionExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, deliveredPostCleanPositionPolicy); }
}

export class DeliveredPostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, deliveredPostCleanQueryPolicy); }
}
