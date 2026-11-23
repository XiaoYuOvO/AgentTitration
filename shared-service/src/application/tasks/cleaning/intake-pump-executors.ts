import type { ActionType } from "../../../../../contracts/src/plan.js";
import { type IntakePumpExecutionRequest, IntakePumpExecutor, type WaterPumpExecutorOptions } from "../primitives/index.js";
import {
  preCleanIntakePumpPolicy, deliveredPostCleanIntakePumpPolicy, postCleanIntakePumpPolicy,
  standaloneCleanIntakePumpPolicy,
} from "./intake-pump-execution-policy.js";

export type CleanIntakePumpExecutionRequest = IntakePumpExecutionRequest<ActionType.Add>;

export class CleanIntakePumpExecutor extends IntakePumpExecutor<ActionType.Add> {
  constructor(options: WaterPumpExecutorOptions) { super(options, preCleanIntakePumpPolicy); }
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
