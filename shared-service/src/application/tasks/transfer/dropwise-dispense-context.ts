import { dropwiseIntervalDecision } from "./dropwise-dispense-pump-context.js";
import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseTargetContext } from "../../actions/dropwise-target-context.js";
import type { DropwiseTargetInput } from "../../actions/dropwise-target-context.js";
import { DropwiseTargetPositionContext } from "../../actions/dropwise-target-position.js";
import { DropwiseDispenseLiftContext } from "../../actions/dropwise-dispense-lift.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { transferPositionQueryNeeded } from "../primitives/position-query-support.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { DropwiseBatchContext } from "./dropwise-batch-context.js";
import type { DispenseContext } from "../core/dispense-driver-scope.js";
import { DropwiseDispenseError, DropwiseDispenseExecutionCode as Code, requireDropwiseDispense as check } from "./dropwise-dispense-execution.js";
import type { DropwiseDispenseExecutionRequest } from "./dropwise-dispense-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

abstract class StageReader {
  abstract capture(input: DropwiseTargetInput, fixed: ValidatedTaskDefinition): DropwiseTargetContext;
  position(_context: DropwiseTargetContext): PositionMotionDecision { throw new DropwiseDispenseError(Code.InvalidState); }
}
class TargetReader extends StageReader {
  override capture(input: DropwiseTargetInput, fixed: ValidatedTaskDefinition) { return DropwiseTargetContext.create(input, fixed); }
  override position(context: DropwiseTargetContext) { return DropwiseTargetPositionContext.fromParent(context).decide(); }
}
class PumpReader extends StageReader {
  override capture(input: DropwiseTargetInput, fixed: ValidatedTaskDefinition) { return DropwiseTargetContext.createDispense(input, fixed); }
}
class LiftReader extends StageReader {
  override capture(input: DropwiseTargetInput, fixed: ValidatedTaskDefinition) { return DropwiseTargetContext.createDispenseLift(input, fixed); }
  override position(context: DropwiseTargetContext) { return DropwiseDispenseLiftContext.create(context, context.definition).decide(); }
}
const target = new TargetReader(), lift = new LiftReader();
const readers: Readonly<Record<TransferStage, StageReader>> = Object.freeze({
  [TransferStage.Lift]: target, [TransferStage.Move]: target, [TransferStage.Lower]: target, [TransferStage.Valve]: target,
  [TransferStage.Pump]: new PumpReader(), [TransferStage.PostLift]: lift, [TransferStage.Done]: lift,
});
export class DropwiseDispenseContext implements DispenseContext {
  private constructor(private readonly current: DropwiseTargetContext, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get transfer() { return this.current.transfer; }
  static initial(options: WaterDispenseExecutorOptions, request: DropwiseDispenseExecutionRequest, fixed?: ValidatedTaskDefinition): DropwiseDispenseContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = this.read(options, request, captured.definition, captured.task), stage = context.current.progress.stage;
    check(context.task.value.task_version === request.expected_task_version && ((stage === DropwiseStage.Target && context.transfer.stage === TransferStage.Lift)
      || (stage === DropwiseStage.Dispense && context.transfer.stage === TransferStage.Pump)));
    return context;
  }
  static read(options: WaterDispenseExecutorOptions, request: DropwiseDispenseExecutionRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): DropwiseDispenseContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const actionProgress = task.value.progress;
    check(actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.transfer_progress !== null);
    let current: DropwiseTargetContext;
    try { current = readers[actionProgress.transfer_progress.stage].capture({ task, device }, fixed); }
    catch (error) { if (error instanceof TransferPositionError) throw new DropwiseDispenseError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index
      && current.transfer.node_id === request.identity.node_id);
    return new DropwiseDispenseContext(current, options.now());
  }
  intervalDecision() { return dropwiseIntervalDecision(this.current.progress.deadline_at, this.task.value.updated_at, this.now_ms); }
  positionDecision(): PositionMotionDecision { return readers[this.transfer.stage].position(this.current); }
  canQueryPosition(): boolean {
    return transferPositionQueryNeeded(this.device, this.transfer.stage) && this.current.preconditionFailure() === null;
  }
  completedTask() {
    try { DropwiseBatchContext.create(this); }
    catch (error) { if (error instanceof DropwiseIntakeError) throw new DropwiseDispenseError(Code.InvalidState); throw error; }
    return this.task;
  }
}
