import { ActionType } from "../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DispenseDriver } from "../core/dispense-driver.js";
import { DispenseDriverScope } from "../core/dispense-driver-scope.js";
import type { WaterDispenseExecutionRequest, WaterDispenseExecutorOptions } from "./water-dispense-execution.js";
import { WaterDispenseContext } from "./water-dispense-context.js";
import { WaterPositionExecutor } from "../primitives/position-executors.js";
import { WaterPositionQueryExecutor } from "../primitives/position-executors.js";
import { WaterValveExecutor } from "../primitives/valve-executors.js";
import { WaterPumpExecutor } from "../primitives/pump-executors.js";

class WaterDispenseScope extends DispenseDriverScope<ActionType.Water> {
  override initial(options: WaterDispenseExecutorOptions, request: WaterDispenseExecutionRequest) { return WaterDispenseContext.initial(options, request); }
  override read(options: WaterDispenseExecutorOptions, request: WaterDispenseExecutionRequest, definition: ValidatedTaskDefinition) {
    return WaterDispenseContext.read(options, request, definition);
  }
  override executors(options: WaterDispenseExecutorOptions) {
    const position = new WaterPositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position, [TransferStage.LiftAfter]: position }),
      query: new WaterPositionQueryExecutor(options), valve: new WaterValveExecutor(options), pump: new WaterPumpExecutor(options) };
  }
}
export class WaterDispenseDriver extends DispenseDriver<ActionType.Water> {
  constructor(options: WaterDispenseExecutorOptions) { super(options, new WaterDispenseScope()); }
}
