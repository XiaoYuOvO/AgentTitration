import { ActionType } from "../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { DispenseDriver } from "./dispense-driver.js";
import { DispenseDriverScope } from "./dispense-driver-scope.js";
import { AddDispenseContext } from "./add-dispense-context.js";
import type { AddDispenseExecutionRequest } from "./add-dispense-context.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";
import { AddTargetPositionExecutor } from "./add-target-position-executor.js";
import { AddTargetPositionQueryExecutor } from "./add-target-position-query-executor.js";
import { AddDispenseLiftExecutor } from "./add-dispense-lift-executor.js";
import { AddDispenseValveExecutor } from "./add-dispense-valve-executor.js";
import { AddDispensePumpExecutor } from "./add-dispense-pump-executor.js";

class AddDispenseScope extends DispenseDriverScope<ActionType.Add> {
  override initial(options: WaterDispenseExecutorOptions, request: AddDispenseExecutionRequest) { return AddDispenseContext.initial(options, request); }
  override read(options: WaterDispenseExecutorOptions, request: AddDispenseExecutionRequest, definition: ValidatedTaskDefinition) {
    return AddDispenseContext.read(options, request, definition);
  }
  override executors(options: WaterDispenseExecutorOptions) {
    const position = new AddTargetPositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.LiftAfter]: new AddDispenseLiftExecutor(options) }), query: new AddTargetPositionQueryExecutor(options),
    valve: new AddDispenseValveExecutor(options), pump: new AddDispensePumpExecutor(options) };
  }
}
export class AddDispenseDriver extends DispenseDriver<ActionType.Add> {
  constructor(options: WaterDispenseExecutorOptions) { super(options, new AddDispenseScope()); }
}
