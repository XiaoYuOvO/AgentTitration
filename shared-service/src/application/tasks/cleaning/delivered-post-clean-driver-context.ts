import { isDeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import { DeliveredPostCleanPositionContext } from "../../actions/delivered-post-clean-position.js";
import { DeliveredPostCleanPostLiftContext } from "../../actions/delivered-post-clean-lift-after.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import type { DropwiseCompletionInput } from "../transfer/dropwise-completion-context.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { DeliveredPostCleanPositionQueryContext } from "./delivered-post-clean-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { CleanDriverError, requireCleanDriver as check, CleanDriverCode as Code } from "./clean-driver-execution.js";
import type { DeliveredPostCleanDriverRequest, DeliveredPostCleanDriverOptions } from "./delivered-post-clean-driver-execution.js";

type Captured = Pick<DeliveredPostCleanContext, "definition" | "task" | "device" | "progress" | "clean">;
abstract class Reader {
  abstract capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition): Captured;
  position(_context: Captured): PositionMotionDecision { throw new CleanDriverError(Code.InvalidState); }
}
class PositionReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanContext.create(input, fixed); }
  override position(context: Captured) { return DeliveredPostCleanPositionContext.fromParent(context).decide(); }
}
class IntakeReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanContext.createIntake(input, fixed); } }
class FilledReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanContext.createFilled(input, fixed); } }
class DispenseReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanContext.createDispenseValve(input, fixed); } }
class ParallelReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DeliveredPostCleanContext.createParallel(input, fixed); } }
class LiftReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) {
    const clean = isDeliveredCleanProgress(input.task.value.progress) ? input.task.value.progress.clean_progress : null; check(clean !== null);
    return clean.cycle_index + 1 < clean.cycle_count ? DeliveredPostCleanContext.createCycle(input, fixed) : DeliveredPostCleanContext.createPostLift(input, fixed);
  }
  override position(context: Captured) { return DeliveredPostCleanPostLiftContext.fromParent(context).decide(); }
}
class DoneReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition): Captured {
    return DeliveredPostCleanContext.createDone(input, fixed);
  }
}
const positioning = new PositionReader(), intake = new IntakeReader();
const readers: Readonly<Record<CleanStage, Reader>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: intake, [CleanStage.Aspirate]: intake, [CleanStage.Settle]: new FilledReader(), [CleanStage.DispenseValve]: new DispenseReader(),
  [CleanStage.ParallelDispense]: new ParallelReader(), [CleanStage.PostLift]: new LiftReader(), [CleanStage.Done]: new DoneReader(),
});
export class DeliveredPostCleanDriverContext {
  private constructor(private readonly current: Captured, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static initial(options: DeliveredPostCleanDriverOptions, request: DeliveredPostCleanDriverRequest, fixed?: ValidatedTaskDefinition): DeliveredPostCleanDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = this.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.clean.stage === CleanStage.Inspect || context.clean.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(context.clean.stage)))); return context;
  }
  static read(options: DeliveredPostCleanDriverOptions, request: DeliveredPostCleanDriverRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): DeliveredPostCleanDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const actionProgress = task.value.progress; check(isDeliveredCleanProgress(actionProgress, request.identity) && actionProgress.clean_progress !== null);
    let current: Captured;
    try { current = readers[actionProgress.clean_progress.stage].capture({ task, device, now_ms: options.now() }, fixed); }
    catch (error) { if (error instanceof DropwiseIntakeError) throw new CleanDriverError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index && current.clean.node_id === request.identity.node_id);
    return new DeliveredPostCleanDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.clean.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { DeliveredPostCleanPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof DropwiseIntakeError || error instanceof TransferPositionError) return false; throw error; }
  }
}
