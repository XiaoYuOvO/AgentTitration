import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { IntakePumpExecutor, type WaterPumpExecutorOptions } from "../../primitives/index.js";
import { standaloneCleanIntakePumpPolicy } from "./intake-pump-execution-policy.js";

export class StandaloneCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Clean> {
  constructor(options: WaterPumpExecutorOptions) { super(options, standaloneCleanIntakePumpPolicy); }
}
