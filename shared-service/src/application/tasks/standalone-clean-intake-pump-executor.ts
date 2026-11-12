import type { ActionType } from "../../../../contracts/src/plan.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import { standaloneCleanIntakePumpScope } from "./intake-pump-executor-scope.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export class StandaloneCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Clean> {
  constructor(options: WaterPumpExecutorOptions) { super(options, standaloneCleanIntakePumpScope); }
}
