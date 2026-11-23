import { ActionType } from "../../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { DispenseDriver, DispenseDriverScope, type DispenseExecutorOptions } from "../shared/index.js";
import { DropwiseIntakeDriverContext } from "./dropwise-intake-driver-context.js";
import type { DropwiseIntakeExecutionRequest } from "./dropwise-intake-driver-context.js";
import { DropwiseSourcePositionExecutor, DropwiseSourcePositionQueryExecutor, DropwiseIntakeLiftExecutor } from "./position-executors.js";
import { DropwiseIntakeValveExecutor } from "./valve-executors.js";
import { DropwiseIntakePumpExecutor } from "./intake-pump-executors.js";

class DropwiseIntakeScope extends DispenseDriverScope<ActionType.Dropwise> {
  override initial(options: DispenseExecutorOptions, request: DropwiseIntakeExecutionRequest) { return DropwiseIntakeDriverContext.initial(options, request); }
  override read(options: DispenseExecutorOptions, request: DropwiseIntakeExecutionRequest, definition: ValidatedTaskDefinition) {
    return DropwiseIntakeDriverContext.read(options, request, definition);
  }
  override executors(options: DispenseExecutorOptions) {
    const position = new DropwiseSourcePositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.PostLift]: new DropwiseIntakeLiftExecutor(options) }), query: new DropwiseSourcePositionQueryExecutor(options),
      valve: new DropwiseIntakeValveExecutor(options), pump: new DropwiseIntakePumpExecutor(options) };
  }
}
export class DropwiseIntakeDriver extends DispenseDriver<ActionType.Dropwise> {
  constructor(options: DispenseExecutorOptions) { super(options, new DropwiseIntakeScope()); }
}
