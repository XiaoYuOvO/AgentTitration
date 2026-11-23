import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { ValveExecutor, type WaterValveExecutorOptions } from "../../primitives/index.js";
import { standaloneCleanDispenseValvePolicy, standaloneCleanIntakeValvePolicy } from "./valve-execution-policy.js";

export class StandaloneCleanDispenseValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanDispenseValvePolicy); }
}

export class StandaloneCleanIntakeValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanIntakeValvePolicy); }
}
