import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";
import { preCleanValvePolicy, postCleanDispenseValvePolicy, postCleanIntakeValvePolicy } from "./valve-execution-policy.js";

export type CleanValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;

export class CleanValveExecutor extends ValveExecutor<PreCleanAction> {
  constructor(options: WaterValveExecutorOptions) { super(options, preCleanValvePolicy); }
}

export class PostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanDispenseValvePolicy); }
}

export class PostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanIntakeValvePolicy); }
}
