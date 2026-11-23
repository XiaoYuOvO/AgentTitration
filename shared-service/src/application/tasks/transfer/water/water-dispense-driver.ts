import type { WaterExecutionRequest } from "./water-execution.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import {
  DispenseDriver, DispenseDriverScope, type DispenseExecutorOptions,
} from "../shared/index.js";
import { WaterDispenseContext } from "./water-dispense-context.js";
import { WaterPositionExecutor, WaterPositionQueryExecutor } from "./position-executors.js";
import { WaterValveExecutor } from "./valve-executors.js";
import { WaterPumpExecutor } from "./pump-executors.js";

class WaterDispenseScope extends DispenseDriverScope<ActionType.Water> {
  override initial(options: DispenseExecutorOptions, request: WaterExecutionRequest) { return WaterDispenseContext.initial(options, request); }
  override read(options: DispenseExecutorOptions, request: WaterExecutionRequest, definition: ValidatedTaskDefinition) {
    return WaterDispenseContext.read(options, request, definition);
  }
  override executors(options: DispenseExecutorOptions) {
    const position = new WaterPositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position, [TransferStage.PostLift]: position }),
      query: new WaterPositionQueryExecutor(options), valve: new WaterValveExecutor(options), pump: new WaterPumpExecutor(options) };
  }
}
export class WaterDispenseDriver extends DispenseDriver<ActionType.Water> {
  constructor(options: DispenseExecutorOptions) { super(options, new WaterDispenseScope()); }
}
