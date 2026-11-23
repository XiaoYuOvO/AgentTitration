import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";
import { deliveredPostCleanDispenseValvePolicy, deliveredPostCleanIntakeValvePolicy } from "./valve-execution-policy.js";

export type DeliveredPostCleanDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, deliveredPostCleanDispenseValvePolicy); }
}

export type DeliveredPostCleanIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, deliveredPostCleanIntakeValvePolicy); }
}
