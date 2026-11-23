import type { ActionType } from "../../../../../../contracts/src/plan.js";
import {
  type PositionExecutionRequest, type PositionAdvanceRequest, type PositionQueryRequest, PositionExecutor,
  type WaterPositionExecutorOptions, PositionQueryExecutor,
} from "../../primitives/index.js";
import {
  addDispenseLiftPolicy, addIntakeLiftPolicy, addSourcePositionPolicy, addTargetPositionPolicy,
} from "./position-execution-policy.js";

export type AddDispenseLiftExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type AddDispenseLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;

export class AddDispenseLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addDispenseLiftPolicy); }
}

export type AddIntakeLiftExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type AddIntakeLiftAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;

export class AddIntakeLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addIntakeLiftPolicy); }
}

export type AddSourcePositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type AddSourcePositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;

export class AddSourcePositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addSourcePositionPolicy); }
}

export type AddSourcePositionQueryRequest = PositionQueryRequest<ActionType.Add>;

export class AddSourcePositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addSourcePositionPolicy); }
}

export type AddTargetPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;

export type AddTargetPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;

export class AddTargetPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addTargetPositionPolicy); }
}

export type AddTargetPositionQueryRequest = PositionQueryRequest<ActionType.Add>;

export class AddTargetPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, addTargetPositionPolicy); }
}
