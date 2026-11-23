import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { dropwiseIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export type DropwiseIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise>;

export class DropwiseIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseIntakePumpPolicy); }
}
