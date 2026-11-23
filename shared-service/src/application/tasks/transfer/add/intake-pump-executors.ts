import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { addIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export type AddIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;

export class AddIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addIntakePumpPolicy); }
}
