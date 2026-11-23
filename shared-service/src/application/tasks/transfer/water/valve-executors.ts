import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { waterValvePolicy } from "./valve-execution-policy.js";
import { ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";

export class WaterValveExecutor extends ValveExecutor<ActionType.Water> {
  constructor(options: WaterValveExecutorOptions) { super(options, waterValvePolicy); }
}
