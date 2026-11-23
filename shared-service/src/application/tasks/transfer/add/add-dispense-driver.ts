import { ActionType } from "../../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DispenseDriver, DispenseDriverScope, type DispenseExecutorOptions } from "../shared/index.js";
import { AddDispenseContext } from "./add-dispense-context.js";
import type { AddDispenseExecutionRequest } from "./add-dispense-context.js";
import { AddTargetPositionExecutor, AddTargetPositionQueryExecutor, AddDispenseLiftExecutor } from "./position-executors.js";
import { AddDispenseValveExecutor } from "./valve-executors.js";
import { AddDispensePumpExecutor } from "./pump-executors.js";

class AddDispenseScope extends DispenseDriverScope<ActionType.Add> {
  override initial(options: DispenseExecutorOptions, request: AddDispenseExecutionRequest) { return AddDispenseContext.initial(options, request); }
  override read(options: DispenseExecutorOptions, request: AddDispenseExecutionRequest, definition: ValidatedTaskDefinition) {
    return AddDispenseContext.read(options, request, definition);
  }
  override executors(options: DispenseExecutorOptions) {
    const position = new AddTargetPositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.PostLift]: new AddDispenseLiftExecutor(options) }), query: new AddTargetPositionQueryExecutor(options),
    valve: new AddDispenseValveExecutor(options), pump: new AddDispensePumpExecutor(options) };
  }
}
export class AddDispenseDriver extends DispenseDriver<ActionType.Add> {
  constructor(options: DispenseExecutorOptions) { super(options, new AddDispenseScope()); }
}
