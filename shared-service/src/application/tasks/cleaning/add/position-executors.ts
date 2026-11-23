import type { ActionType } from "../../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, type PositionAdvanceRequest, PositionExecutor,
  type WaterPositionExecutorOptions, type PositionQueryRequest, PositionQueryExecutor,
} from "../../primitives/index.js";
import {
  preCleanPositionPolicy, postCleanPostLiftPolicy, postCleanPositionPolicy, postCleanQueryPolicy,
} from "./position-execution-policy.js";

export type CleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type CleanPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;

export class CleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionPolicy); }
}

export type CleanPositionQueryRequest = PositionQueryRequest<ActionType.Add>;

export class CleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionPolicy); }
}

export class PostCleanPostLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPostLiftPolicy); }
}

export class PostCleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPositionPolicy); }
}

export class PostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanQueryPolicy); }
}
