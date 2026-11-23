import type { ActionType } from "../../../../../contracts/src/plan.js";
import {
  titrationEndpointLiftPolicy, titrationIntakeLiftPolicy, titrationSourcePositionPolicy,
  titrationTargetPositionPolicy,
} from "./position-execution-policy.js";
import {
  PositionExecutor, type WaterPositionExecutorOptions, type PositionExecutionRequest,
  type PositionAdvanceRequest, type PositionQueryRequest, PositionQueryExecutor,
} from "../primitives/index.js";

export class TitrationEndpointLiftExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationEndpointLiftPolicy); }
}

export type TitrationIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;

export type TitrationIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;

export class TitrationIntakeLiftExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationIntakeLiftPolicy); }
}

export type TitrationSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;

export type TitrationSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;

export type TitrationSourcePositionQueryRequest = PositionQueryRequest<ActionType.Titrate>;

export class TitrationSourcePositionExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationSourcePositionPolicy); }
}

export class TitrationSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationSourcePositionPolicy); }
}

export type TitrationTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Titrate>;

export type TitrationTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Titrate>;

export type TitrationTargetPositionQueryRequest = PositionQueryRequest<ActionType.Titrate>;

export class TitrationTargetPositionExecutor extends PositionExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationTargetPositionPolicy); }
}

export class TitrationTargetPositionQueryExecutor extends PositionQueryExecutor<ActionType.Titrate> {
  constructor(options: WaterPositionExecutorOptions) { super(options, titrationTargetPositionPolicy); }
}
