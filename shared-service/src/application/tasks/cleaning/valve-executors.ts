import type { ActionType } from "../../../../../contracts/src/plan.js";
import { type ValveExecutionRequest, ValveExecutor, type WaterValveExecutorOptions } from "../primitives/index.js";
import {
  preCleanValvePolicy, deliveredPostCleanDispenseValvePolicy, deliveredPostCleanIntakeValvePolicy,
  postCleanDispenseValvePolicy, postCleanIntakeValvePolicy, standaloneCleanDispenseValvePolicy,
  standaloneCleanIntakeValvePolicy,
} from "./valve-execution-policy.js";

export type CleanValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;

export class CleanValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, preCleanValvePolicy); }
}

export type DeliveredPostCleanDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, deliveredPostCleanDispenseValvePolicy); }
}

export type DeliveredPostCleanIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;

export class DeliveredPostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, deliveredPostCleanIntakeValvePolicy); }
}

export class PostCleanDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanDispenseValvePolicy); }
}

export class PostCleanIntakeValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, postCleanIntakeValvePolicy); }
}

export class StandaloneCleanDispenseValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanDispenseValvePolicy); }
}

export class StandaloneCleanIntakeValveExecutor extends ValveExecutor<ActionType.Clean> {
  constructor(options: WaterValveExecutorOptions) { super(options, standaloneCleanIntakeValvePolicy); }
}
