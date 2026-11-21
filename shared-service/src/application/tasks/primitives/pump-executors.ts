import type { ActionType } from "../../../../../contracts/src/plan.js";
import { addDispensePumpPolicy, dropwiseDispensePumpPolicy, waterPumpPolicy } from "./pump-execution-policy.js";
import type { PumpExecutionRequest } from "./pump-execution.js";
import { PumpExecutor } from "./pump-executor.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type AddDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Add>;
export class AddDispensePumpExecutor extends PumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addDispensePumpPolicy); }
}

export type DropwiseDispensePumpExecutionRequest = PumpExecutionRequest<ActionType.Dropwise>;
export class DropwiseDispensePumpExecutor extends PumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseDispensePumpPolicy); }
}

export class WaterPumpExecutor extends PumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterPumpPolicy); }
}
