import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { preCleanIntakePumpPolicy, postCleanIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export type CleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;

export class CleanIntakePumpExecutor extends IntakePumpExecutor<PreCleanAction> {
  constructor(options: WaterPumpExecutorOptions) { super(options, preCleanIntakePumpPolicy); }
}

export class PostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, postCleanIntakePumpPolicy); }
}
