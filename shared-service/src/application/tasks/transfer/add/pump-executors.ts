import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type PumpExecutionRequest, PumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { addDispensePumpPolicy } from "./pump-execution-policy.js";

export type AddDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Add>;

export class AddDispensePumpExecutor extends PumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addDispensePumpPolicy); }
}
