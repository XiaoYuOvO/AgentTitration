import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddTargetContext } from "../../actions/add-target-context.js";
import type { AddTargetInput } from "../../actions/add-target-context.js";
import { AddTargetPositionContext } from "../../actions/add-target-position.js";
import { AddDispenseLiftContext } from "../../actions/add-dispense-lift.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { AddTargetPositionQueryContext } from "./add-target-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { AddIntakeError } from "./add-intake-context.js";
import { AddBatchContext } from "./add-batch-context.js";
import type { DispenseContext, DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

export type AddDispenseExecutionRequest = DispenseExecutionRequest<ActionType.Add>;
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
abstract class StageReader {
  abstract capture(input: AddTargetInput, fixed: ValidatedTaskDefinition): AddTargetContext;
  position(_context: AddTargetContext): PositionMotionDecision { throw new WaterDispenseError(Code.InvalidState); }
}
class TargetReader extends StageReader {
  override capture(input: AddTargetInput, fixed: ValidatedTaskDefinition) { return AddTargetContext.create(input, fixed); }
  override position(context: AddTargetContext) { return AddTargetPositionContext.create(context, context.definition).decide(); }
}
class PumpReader extends StageReader {
  override capture(input: AddTargetInput, fixed: ValidatedTaskDefinition) { return AddTargetContext.createDispense(input, fixed); }
}
class LiftReader extends StageReader {
  override capture(input: AddTargetInput, fixed: ValidatedTaskDefinition) { return AddTargetContext.createDispenseLift(input, fixed); }
  override position(context: AddTargetContext) { return AddDispenseLiftContext.create(context, context.definition).decide(); }
}
const target = new TargetReader(), lift = new LiftReader();
const readers: Readonly<Record<TransferStage, StageReader>> = Object.freeze({
  [TransferStage.Lift]: target, [TransferStage.Move]: target, [TransferStage.Lower]: target, [TransferStage.Valve]: target,
  [TransferStage.Pump]: new PumpReader(), [TransferStage.LiftAfter]: lift, [TransferStage.Done]: lift,
});
export class AddDispenseContext implements DispenseContext {
  private constructor(private readonly current: AddTargetContext, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get transfer() { return this.current.transfer; }
  static initial(options: WaterDispenseExecutorOptions, request: AddDispenseExecutionRequest): AddDispenseContext {
    const definition = ValidatedTaskDefinition.create(options.store.readTask(request.task_id)); check(definition !== undefined);
    const context = AddDispenseContext.read(options, request, definition);
    check(context.task.value.task_version === request.expected_task_version && context.current.progress.stage === AddStage.Target && context.transfer.stage === TransferStage.Lift);
    return context;
  }
  static read(options: WaterDispenseExecutorOptions, request: AddDispenseExecutionRequest, fixed: ValidatedTaskDefinition): AddDispenseContext {
    const task = options.store.readTask(request.task_id), device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const parent = task.value.progress;
    check(parent?.action === ActionType.Add && !parent.completed && parent.transfer_progress !== null);
    let current: AddTargetContext;
    try { current = readers[parent.transfer_progress.stage].capture({ task, device }, fixed); }
    catch (error) { if (error instanceof TransferPositionError) throw new WaterDispenseError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index
      && current.transfer.node_id === request.identity.node_id);
    return new AddDispenseContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.transfer.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { AddTargetPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof TransferPositionError) return false; throw error; }
  }
  completedTask() {
    try { AddBatchContext.create(this); }
    catch (error) { if (error instanceof AddIntakeError) throw new WaterDispenseError(Code.InvalidState); throw error; }
    return this.task;
  }
}
