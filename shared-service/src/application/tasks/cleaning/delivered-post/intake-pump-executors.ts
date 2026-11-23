import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { deliveredPostCleanIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export type DeliveredPostCleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterPumpExecutorOptions) { super(options, deliveredPostCleanIntakePumpPolicy); }
}
