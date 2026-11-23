import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";
import { dropwiseDispenseValvePolicy, dropwiseIntakeValvePolicy } from "./valve-execution-policy.js";

export type DropwiseDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;

export class DropwiseDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseDispenseValvePolicy); }
}

export type DropwiseIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;

export class DropwiseIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseIntakeValvePolicy); }
}
