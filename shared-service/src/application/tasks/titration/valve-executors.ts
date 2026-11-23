import type { ActionType } from "../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../primitives/index.js";
import { titrationDispenseValvePolicy, titrationIntakeValvePolicy } from "./valve-execution-policy.js";

export type TitrationDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Titrate>;

export class TitrationDispenseValveExecutor extends ValveExecutor<ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, titrationDispenseValvePolicy); }
}

export type TitrationIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Titrate>;

export class TitrationIntakeValveExecutor extends ValveExecutor<ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, titrationIntakeValvePolicy); }
}
