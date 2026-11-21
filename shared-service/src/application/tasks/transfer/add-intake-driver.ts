import { ActionType } from "../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DispenseDriver } from "../core/dispense-driver.js";
import { DispenseDriverScope } from "../core/dispense-driver-scope.js";
import { AddIntakeDriverContext } from "./add-intake-driver-context.js";
import type { AddIntakeExecutionRequest } from "./add-intake-driver-context.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";
import { AddSourcePositionExecutor } from "../primitives/position-executors.js";
import { AddSourcePositionQueryExecutor } from "../primitives/position-executors.js";
import { AddIntakeLiftExecutor } from "../primitives/position-executors.js";
import { AddIntakeValveExecutor } from "../primitives/valve-executors.js";
import { AddIntakePumpExecutor } from "../primitives/intake-pump-executors.js";

class AddIntakeScope extends DispenseDriverScope<ActionType.Add> {
  override initial(options: WaterDispenseExecutorOptions, request: AddIntakeExecutionRequest) { return AddIntakeDriverContext.initial(options, request); }
  override read(options: WaterDispenseExecutorOptions, request: AddIntakeExecutionRequest, definition: ValidatedTaskDefinition) {
    return AddIntakeDriverContext.read(options, request, definition);
  }
  override executors(options: WaterDispenseExecutorOptions) {
    const position = new AddSourcePositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.LiftAfter]: new AddIntakeLiftExecutor(options) }), query: new AddSourcePositionQueryExecutor(options),
      valve: new AddIntakeValveExecutor(options), pump: new AddIntakePumpExecutor(options) };
  }
}
export class AddIntakeDriver extends DispenseDriver<ActionType.Add> {
  constructor(options: WaterDispenseExecutorOptions) { super(options, new AddIntakeScope()); }
}
