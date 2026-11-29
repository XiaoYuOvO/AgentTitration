import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, type PositionAdvanceRequest, PositionExecutor,
  type WaterPositionExecutorOptions, type PositionQueryRequest, PositionQueryExecutor,
} from "../../primitives/index.js";
import {
  preCleanPositionPolicy, postCleanPostLiftPolicy, postCleanPositionPolicy, postCleanQueryPolicy,
} from "./position-execution-policy.js";

export type CleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type CleanPositionAdvanceRequest = PositionAdvanceRequest<PreCleanAction>;

export class CleanPositionExecutor extends PositionExecutor<PreCleanAction> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionPolicy); }
}

export type CleanPositionQueryRequest = PositionQueryRequest<ActionType.Add>;

export class CleanPositionQueryExecutor extends PositionQueryExecutor<PreCleanAction> {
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
