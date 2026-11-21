import type { ActionType } from "../../../../../contracts/src/plan.js";
import { addIntakePumpPolicy, dropwiseIntakePumpPolicy, deliveredPostCleanIntakePumpPolicy, postCleanIntakePumpPolicy, preCleanIntakePumpPolicy, standaloneCleanIntakePumpPolicy, titrationIntakePumpPolicy, waterIntakePumpPolicy } from "./intake-pump-execution-policy.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import { IntakePumpExecutor } from "./intake-pump-executor.js";
import type { WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type AddIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;
export class AddIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, addIntakePumpPolicy); }
}

export type CleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;
export class CleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, preCleanIntakePumpPolicy); }
}

export type DropwiseIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise>;
export class DropwiseIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise> {
  constructor(options: WaterPumpExecutorOptions) { super(options, dropwiseIntakePumpPolicy); }
}

export type DeliveredPostCleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Dropwise | ActionType.Titrate>;
export class DeliveredPostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: WaterPumpExecutorOptions) { super(options, deliveredPostCleanIntakePumpPolicy); }
}

export class PostCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, postCleanIntakePumpPolicy); }
}

export class StandaloneCleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Clean> {
  constructor(options: WaterPumpExecutorOptions) { super(options, standaloneCleanIntakePumpPolicy); }
}

export type TitrationIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Titrate>;
export class TitrationIntakePumpExecutor extends IntakePumpExecutor<ActionType.Titrate> {
  constructor(options: WaterPumpExecutorOptions) { super(options, titrationIntakePumpPolicy); }
}

export class WaterIntakePumpExecutor extends IntakePumpExecutor<ActionType.Water> {
  constructor(options: WaterPumpExecutorOptions) { super(options, waterIntakePumpPolicy); }
}
