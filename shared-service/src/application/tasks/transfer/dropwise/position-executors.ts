import type { ActionType } from "../../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, type PositionAdvanceRequest, type PositionQueryRequest, PositionExecutor,
  type WaterPositionExecutorOptions, PositionQueryExecutor,
} from "../../primitives/index.js";
import {
  dropwiseDispenseLiftPolicy, dropwiseIntakeLiftPolicy, dropwiseSourcePositionPolicy,
  dropwiseTargetPositionPolicy,
} from "./position-execution-policy.js";

export type DropwiseDispenseLiftExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;

export type DropwiseDispenseLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;

export class DropwiseDispenseLiftExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseDispenseLiftPolicy); }
}

export type DropwiseIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;

export type DropwiseIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;

export class DropwiseIntakeLiftExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseIntakeLiftPolicy); }
}

export type DropwiseSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;

export type DropwiseSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;

export type DropwiseSourcePositionQueryRequest = PositionQueryRequest<ActionType.Dropwise>;

export class DropwiseSourcePositionExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseSourcePositionPolicy); }
}

export class DropwiseSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseSourcePositionPolicy); }
}

export type DropwiseTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Dropwise>;

export type DropwiseTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Dropwise>;

export type DropwiseTargetPositionQueryRequest = PositionQueryRequest<ActionType.Dropwise>;

export class DropwiseTargetPositionExecutor extends PositionExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseTargetPositionPolicy); }
}

export class DropwiseTargetPositionQueryExecutor extends PositionQueryExecutor<ActionType.Dropwise> {
  constructor(options: WaterPositionExecutorOptions) { super(options, dropwiseTargetPositionPolicy); }
}
