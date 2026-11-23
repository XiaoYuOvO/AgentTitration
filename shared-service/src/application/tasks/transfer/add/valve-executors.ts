import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";
import { addDispenseValvePolicy, addIntakeValvePolicy } from "./valve-execution-policy.js";

export type AddDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;

export class AddDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, addDispenseValvePolicy); }
}

export type AddIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;

export class AddIntakeValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, addIntakeValvePolicy); }
}
