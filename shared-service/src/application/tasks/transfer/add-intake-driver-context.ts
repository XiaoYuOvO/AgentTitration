import { AddStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddSourceContext } from "../../actions/add-source-context.js";
import type { AddSourceInput } from "../../actions/add-source-context.js";
import { AddSourcePositionContext } from "../../actions/add-source-position.js";
import { AddIntakeLiftContext } from "../../actions/add-intake-lift.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { AddSourcePositionQueryContext } from "./add-source-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { AddIntakeError } from "./add-intake-context.js";
import { AddTargetContext } from "./add-target-context.js";
import type { DispenseContext, DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

export type AddIntakeExecutionRequest = DispenseExecutionRequest<ActionType.Add>;
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
abstract class StageReader {
  abstract capture(input: AddSourceInput, fixed: ValidatedTaskDefinition): AddSourceContext;
  position(_context: AddSourceContext): PositionMotionDecision { throw new WaterDispenseError(Code.InvalidState); }
}
class SourceReader extends StageReader {
  override capture(input: AddSourceInput, fixed: ValidatedTaskDefinition) { return AddSourceContext.create(input, fixed); }
  override position(context: AddSourceContext) { return AddSourcePositionContext.create(context, context.definition).decide(); }
}
class PumpReader extends StageReader {
  override capture(input: AddSourceInput, fixed: ValidatedTaskDefinition) { return AddSourceContext.createAspirate(input, fixed); }
}
class LiftReader extends StageReader {
  override capture(input: AddSourceInput, fixed: ValidatedTaskDefinition) { return AddSourceContext.createIntakeLift(input, fixed); }
  override position(context: AddSourceContext) { return AddIntakeLiftContext.create(context, context.definition).decide(); }
}
const source = new SourceReader(), lift = new LiftReader();
const readers: Readonly<Record<TransferStage, StageReader>> = Object.freeze({
  [TransferStage.Lift]: source, [TransferStage.Move]: source, [TransferStage.Lower]: source, [TransferStage.Valve]: source,
  [TransferStage.Pump]: new PumpReader(), [TransferStage.LiftAfter]: lift, [TransferStage.Done]: lift,
});
export class AddIntakeDriverContext implements DispenseContext {
  private constructor(private readonly current: AddSourceContext, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get transfer() { return this.current.transfer; }
  static initial(options: WaterDispenseExecutorOptions, request: AddIntakeExecutionRequest): AddIntakeDriverContext {
    const definition = ValidatedTaskDefinition.create(options.store.readTask(request.task_id)); check(definition !== undefined);
    const context = AddIntakeDriverContext.read(options, request, definition);
    check(context.task.value.task_version === request.expected_task_version && context.current.progress.stage === AddStage.Source && context.transfer.stage === TransferStage.Lift);
    return context;
  }
  static read(options: WaterDispenseExecutorOptions, request: AddIntakeExecutionRequest, fixed: ValidatedTaskDefinition): AddIntakeDriverContext {
    const task = options.store.readTask(request.task_id), device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const parent = task.value.progress;
    check(parent?.action === ActionType.Add && !parent.completed && parent.transfer_progress !== null);
    let current: AddSourceContext;
    try { current = readers[parent.transfer_progress.stage].capture({ task, device }, fixed); }
    catch (error) { if (error instanceof TransferPositionError) throw new WaterDispenseError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index
      && current.transfer.node_id === request.identity.node_id);
    return new AddIntakeDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.transfer.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { AddSourcePositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof TransferPositionError) return false; throw error; }
  }
  completedTask() {
    try { return AddTargetContext.create(this).intake.task; }
    catch (error) { if (error instanceof AddIntakeError) throw new WaterDispenseError(Code.InvalidState); throw error; }
  }
}
