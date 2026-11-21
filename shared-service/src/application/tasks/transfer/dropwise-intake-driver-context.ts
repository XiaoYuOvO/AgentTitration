import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseSourceContext } from "../../actions/dropwise-source-context.js";
import type { DropwiseSourceInput } from "../../actions/dropwise-source-context.js";
import { DropwiseSourcePositionContext } from "../../actions/dropwise-source-position.js";
import { DropwiseIntakeLiftContext } from "../../actions/dropwise-intake-lift.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { transferPositionQueryNeeded } from "../primitives/position-query-support.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { DropwiseTargetContext } from "./dropwise-target-context.js";
import type { DispenseContext, DispenseExecutionRequest } from "../core/dispense-driver-scope.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

export type DropwiseIntakeExecutionRequest = DispenseExecutionRequest<ActionType.Dropwise>;
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
abstract class StageReader {
  abstract capture(input: DropwiseSourceInput, fixed: ValidatedTaskDefinition): DropwiseSourceContext;
  position(_context: DropwiseSourceContext): PositionMotionDecision { throw new WaterDispenseError(Code.InvalidState); }
}
class SourceReader extends StageReader {
  override capture(input: DropwiseSourceInput, fixed: ValidatedTaskDefinition) { return DropwiseSourceContext.create(input, fixed); }
  override position(context: DropwiseSourceContext) { return DropwiseSourcePositionContext.fromParent(context).decide(); }
}
class PumpReader extends StageReader {
  override capture(input: DropwiseSourceInput, fixed: ValidatedTaskDefinition) { return DropwiseSourceContext.createAspirate(input, fixed); }
}
class LiftReader extends StageReader {
  override capture(input: DropwiseSourceInput, fixed: ValidatedTaskDefinition) { return DropwiseSourceContext.createIntakeLift(input, fixed); }
  override position(context: DropwiseSourceContext) { return DropwiseIntakeLiftContext.fromParent(context).decide(); }
}
const source = new SourceReader(), lift = new LiftReader();
const readers: Readonly<Record<TransferStage, StageReader>> = Object.freeze({
  [TransferStage.Lift]: source, [TransferStage.Move]: source, [TransferStage.Lower]: source, [TransferStage.Valve]: source,
  [TransferStage.Pump]: new PumpReader(), [TransferStage.PostLift]: lift, [TransferStage.Done]: lift,
});
export class DropwiseIntakeDriverContext implements DispenseContext {
  private constructor(private readonly current: DropwiseSourceContext, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get transfer() { return this.current.transfer; }
  static initial(options: WaterDispenseExecutorOptions, request: DropwiseIntakeExecutionRequest): DropwiseIntakeDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id)); check(captured !== undefined);
    const context = DropwiseIntakeDriverContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && context.current.progress.stage === DropwiseStage.Source && context.transfer.stage === TransferStage.Lift);
    return context;
  }
  static read(options: WaterDispenseExecutorOptions, request: DropwiseIntakeExecutionRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): DropwiseIntakeDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const actionProgress = task.value.progress;
    check(actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.transfer_progress !== null);
    let current: DropwiseSourceContext;
    try { current = readers[actionProgress.transfer_progress.stage].capture({ task, device }, fixed); }
    catch (error) { if (error instanceof TransferPositionError) throw new WaterDispenseError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index
      && current.transfer.node_id === request.identity.node_id);
    return new DropwiseIntakeDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.transfer.stage].position(this.current); }
  canQueryPosition(): boolean {
    return transferPositionQueryNeeded(this.device, this.transfer.stage) && this.current.preconditionFailure() === null;
  }
  completedTask() {
    try { return DropwiseTargetContext.create(this).task; }
    catch (error) { if (error instanceof DropwiseIntakeError) throw new WaterDispenseError(Code.InvalidState); throw error; }
  }
}
