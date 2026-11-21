import { ActionType } from "../../../../../contracts/src/plan.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DispenseDriver } from "../core/dispense-driver.js";
import { DispenseDriverScope } from "../core/dispense-driver-scope.js";
import { DropwiseIntakeDriverContext } from "./dropwise-intake-driver-context.js";
import type { DropwiseIntakeExecutionRequest } from "./dropwise-intake-driver-context.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";
import { DropwiseSourcePositionExecutor, DropwiseSourcePositionQueryExecutor } from "../primitives/position-executors.js";
import { DropwiseIntakeLiftExecutor } from "../primitives/position-executors.js";
import { DropwiseIntakeValveExecutor } from "../primitives/valve-executors.js";
import { DropwiseIntakePumpExecutor } from "../primitives/intake-pump-executors.js";

class DropwiseIntakeScope extends DispenseDriverScope<ActionType.Dropwise> {
  override initial(options: WaterDispenseExecutorOptions, request: DropwiseIntakeExecutionRequest) { return DropwiseIntakeDriverContext.initial(options, request); }
  override read(options: WaterDispenseExecutorOptions, request: DropwiseIntakeExecutionRequest, definition: ValidatedTaskDefinition) {
    return DropwiseIntakeDriverContext.read(options, request, definition);
  }
  override executors(options: WaterDispenseExecutorOptions) {
    const position = new DropwiseSourcePositionExecutor(options);
    return { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.LiftAfter]: new DropwiseIntakeLiftExecutor(options) }), query: new DropwiseSourcePositionQueryExecutor(options),
      valve: new DropwiseIntakeValveExecutor(options), pump: new DropwiseIntakePumpExecutor(options) };
  }
}
export class DropwiseIntakeDriver extends DispenseDriver<ActionType.Dropwise> {
  constructor(options: WaterDispenseExecutorOptions) { super(options, new DropwiseIntakeScope()); }
}
