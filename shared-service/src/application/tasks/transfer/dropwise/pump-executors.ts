import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type PumpExecutionRequest, PumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { dropwiseDispensePumpPolicy } from "./pump-execution-policy.js";

export type DropwiseDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Dropwise>;

export class DropwiseDispensePumpExecutor extends PumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseDispensePumpPolicy); }
}
