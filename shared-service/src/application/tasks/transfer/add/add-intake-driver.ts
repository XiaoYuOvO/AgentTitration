import { ActionType } from "../../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DispenseDriver, DispenseDriverScope, type DispenseExecutorOptions } from "../shared/index.js";
import { AddIntakeDriverContext } from "./add-intake-driver-context.js";
import type { AddIntakeExecutionRequest } from "./add-intake-driver-context.js";
import { AddSourcePositionExecutor, AddSourcePositionQueryExecutor, AddIntakeLiftExecutor } from "./position-executors.js";
import { AddIntakeValveExecutor } from "./valve-executors.js";
import { AddIntakePumpExecutor } from "./intake-pump-executors.js";

class AddIntakeScope extends DispenseDriverScope<ActionType.Add> {
  override initial(options: DispenseExecutorOptions, request: AddIntakeExecutionRequest) { return AddIntakeDriverContext.initial(options, request); }
  override read(options: DispenseExecutorOptions, request: AddIntakeExecutionRequest, definition: ValidatedTaskDefinition) {
    return AddIntakeDriverContext.read(options, request, definition);
  }
  override executors(options: DispenseExecutorOptions) {
    const position = new AddSourcePositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.PostLift]: new AddIntakeLiftExecutor(options) }), query: new AddSourcePositionQueryExecutor(options),
      valve: new AddIntakeValveExecutor(options), pump: new AddIntakePumpExecutor(options) };
  }
}
export class AddIntakeDriver extends DispenseDriver<ActionType.Add> {
  constructor(options: DispenseExecutorOptions) { super(options, new AddIntakeScope()); }
}
