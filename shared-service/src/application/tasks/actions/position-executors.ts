import type { ActionType } from "../../../../../contracts/src/plan.js";
import { shakePositionPolicy } from "./position-execution-policy.js";
import { PositionExecutor, type WaterPositionExecutorOptions } from "../primitives/index.js";

export class ShakePositionExecutor extends PositionExecutor<ActionType.Shake> {
  constructor(options: WaterPositionExecutorOptions) { super(options, shakePositionPolicy); }
}
