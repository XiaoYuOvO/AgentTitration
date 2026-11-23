import type { ActionType } from "../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../primitives/index.js";
import { titrationIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export type TitrationIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Titrate>;

export class TitrationIntakePumpExecutor extends IntakePumpExecutor<ActionType.Titrate> {
  constructor(options: WaterPumpExecutorOptions) { super(options, titrationIntakePumpPolicy); }
}
