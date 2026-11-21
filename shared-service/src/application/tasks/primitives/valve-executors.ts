import type { ActionType } from "../../../../../contracts/src/plan.js";
import { addDispenseValvePolicy, addIntakeValvePolicy, dropwiseDispenseValvePolicy, dropwiseIntakeValvePolicy, deliveredPostCleanDispenseValvePolicy, deliveredPostCleanIntakeValvePolicy, postCleanDispenseValvePolicy, postCleanIntakeValvePolicy, preCleanValvePolicy, standaloneCleanDispenseValvePolicy, standaloneCleanIntakeValvePolicy, titrationDispenseValvePolicy, titrationIntakeValvePolicy, waterValvePolicy } from "./valve-execution-policy.js";
import type { ValveExecutionRequest } from "./valve-execution.js";
import { ValveExecutor } from "./valve-executor.js";
import type { WaterValveExecutorOptions } from "./water-valve-execution.js";

export type AddDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;
export class AddDispenseValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, addDispenseValvePolicy); }
}

export type AddIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;
export class AddIntakeValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, addIntakeValvePolicy); }
}

export type CleanValveExecutionRequest = ValveExecutionRequest<ActionType.Add>;
export class CleanValveExecutor extends ValveExecutor<ActionType.Add> {
  constructor(options: WaterValveExecutorOptions) { super(options, preCleanValvePolicy); }
}

export type DropwiseDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwiseDispenseValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseDispenseValvePolicy); }
}

export type DropwiseIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Dropwise>;
export class DropwiseIntakeValveExecutor extends ValveExecutor<ActionType.Dropwise> {
  constructor(options: WaterValveExecutorOptions) { super(options, dropwiseIntakeValvePolicy); }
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

export type TitrationDispenseValveExecutionRequest = ValveExecutionRequest<ActionType.Titrate>;
export class TitrationDispenseValveExecutor extends ValveExecutor<ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, titrationDispenseValvePolicy); }
}

export type TitrationIntakeValveExecutionRequest = ValveExecutionRequest<ActionType.Titrate>;
export class TitrationIntakeValveExecutor extends ValveExecutor<ActionType.Titrate> {
  constructor(options: WaterValveExecutorOptions) { super(options, titrationIntakeValvePolicy); }
}

export class WaterValveExecutor extends ValveExecutor<ActionType.Water> {
  constructor(options: WaterValveExecutorOptions) { super(options, waterValvePolicy); }
}
