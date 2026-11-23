import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { PositionExecutor, type WaterPositionExecutorOptions, PositionQueryExecutor } from "../../primitives/index.js";
import { standaloneCleanPostLiftPolicy, standaloneCleanPositionPolicy, standaloneCleanQueryPolicy } from "./position-execution-policy.js";

export class StandaloneCleanPostLiftExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanPostLiftPolicy); }
}

export class StandaloneCleanPositionExecutor extends PositionExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanPositionPolicy); }
}

export class StandaloneCleanPositionQueryExecutor extends PositionQueryExecutor<ActionType.Clean> {
  constructor(options: WaterPositionExecutorOptions) { super(options, standaloneCleanQueryPolicy); }
}
