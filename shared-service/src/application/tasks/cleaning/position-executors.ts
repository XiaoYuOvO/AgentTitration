import type { ActionType } from "../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, type PositionAdvanceRequest, type PositionQueryRequest, PositionExecutor,
  type WaterPositionExecutorOptions, PositionQueryExecutor,
} from "../primitives/index.js";
import {
  preCleanPositionPolicy, deliveredPostCleanPostLiftPolicy, deliveredPostCleanPositionPolicy,
  deliveredPostCleanQueryPolicy, postCleanPostLiftPolicy, postCleanPositionPolicy, postCleanQueryPolicy,
  standaloneCleanPostLiftPolicy, standaloneCleanPositionPolicy, standaloneCleanQueryPolicy,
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

export class PostCleanPostLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPostLiftPolicy); }
}

export class PostCleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPositionPolicy); }
}

export class PostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanQueryPolicy); }
}

export class StandaloneCleanPostLiftExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanPostLiftPolicy); }
}

export class StandaloneCleanPositionExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanPositionPolicy); }
}

export class StandaloneCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanQueryPolicy); }
}
