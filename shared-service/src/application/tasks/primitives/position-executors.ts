import type { ActionType } from "../../../../../contracts/src/plan.js";
import { addDispenseLiftPolicy, addIntakeLiftPolicy, addSourcePositionPolicy, addTargetPositionPolicy, dropwiseDispenseLiftPolicy, dropwiseIntakeLiftPolicy, deliveredPostCleanPostLiftPolicy, deliveredPostCleanPositionPolicy, deliveredPostCleanQueryPolicy, dropwiseSourcePositionPolicy, dropwiseTargetPositionPolicy, postCleanPostLiftPolicy, postCleanPositionPolicy, postCleanQueryPolicy, preCleanPositionPolicy, shakePositionPolicy, standaloneCleanPostLiftPolicy, standaloneCleanPositionPolicy, standaloneCleanQueryPolicy, titrationEndpointLiftPolicy, titrationIntakeLiftPolicy, titrationSourcePositionPolicy, titrationTargetPositionPolicy, waterPositionPolicy } from "./position-execution-policy.js";
import type { PositionAdvanceRequest, PositionExecutionRequest, PositionQueryRequest } from "./position-execution.js";
import { PositionExecutor } from "./position-executor.js";
import { PositionQueryExecutor } from "./position-query-executor.js";
import type { WaterPositionExecutorOptions } from "./water-position-execution.js";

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

export type CleanPositionExecutionRequest = PositionExecutionRequest<ActionType.Add>;
export type CleanPositionAdvanceRequest = PositionAdvanceRequest<ActionType.Add>;
export class CleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionPolicy); }
}

export type CleanPositionQueryRequest = PositionQueryRequest<ActionType.Add>;
export class CleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, preCleanPositionPolicy); }
}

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

export class PostCleanPostLiftExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPostLiftPolicy); }
}

export class PostCleanPositionExecutor extends PositionExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanPositionPolicy); }
}
export class PostCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Add> {
  constructor(options: WaterPositionExecutorOptions) { super(options, postCleanQueryPolicy); }
}

export class ShakePositionExecutor extends PositionExecutor<ActionType.Shake> {
  constructor(options: WaterPositionExecutorOptions) { super(options, shakePositionPolicy); }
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

export class WaterPositionExecutor extends PositionExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionPolicy); }
}

export type WaterPositionQueryRequest = PositionQueryRequest<ActionType.Water>;
export class WaterPositionQueryExecutor extends PositionQueryExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionPolicy); }
}
