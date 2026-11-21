import { isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwisePostCleanContext } from "../../actions/dropwise-post-clean-context.js";
import { DropwisePostCleanPositionContext } from "../../actions/dropwise-post-clean-position.js";
import { DropwisePostCleanPostLiftContext } from "../../actions/dropwise-post-clean-lift-after.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { DropwiseCompletionContext } from "../transfer/dropwise-completion-context.js";
import type { DropwiseCompletionInput } from "../transfer/dropwise-completion-context.js";
import { DropwiseIntakeError } from "../transfer/dropwise-intake-context.js";
import { DropwisePostCleanPositionQueryContext } from "./dropwise-post-clean-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { CleanDriverError, requireCleanDriver as check, CleanDriverCode as Code } from "./clean-driver-execution.js";
import type { DropwisePostCleanDriverRequest, DropwisePostCleanDriverOptions } from "./dropwise-post-clean-driver-execution.js";

type Captured = Pick<DropwisePostCleanContext, "definition" | "task" | "device" | "progress" | "clean">;
abstract class Reader {
  abstract capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition): Captured;
  position(_context: Captured): PositionMotionDecision { throw new CleanDriverError(Code.InvalidState); }
}
class PositionReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DropwisePostCleanContext.create(input, fixed); }
  override position(context: Captured) { return DropwisePostCleanPositionContext.fromParent(context).decide(); }
}
class IntakeReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DropwisePostCleanContext.createIntake(input, fixed); } }
class FilledReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DropwisePostCleanContext.createFilled(input, fixed); } }
class DispenseReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DropwisePostCleanContext.createDispenseValve(input, fixed); } }
class ParallelReader extends Reader { override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) { return DropwisePostCleanContext.createParallel(input, fixed); } }
class LiftReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition) {
    const clean = input.task.value.progress?.action === ActionType.Dropwise ? input.task.value.progress.clean_progress : null; check(clean !== null);
    return clean.cycle_index + 1 < clean.cycle_count ? DropwisePostCleanContext.createCycle(input, fixed) : DropwisePostCleanContext.createPostLift(input, fixed);
  }
  override position(context: Captured) { return DropwisePostCleanPostLiftContext.fromParent(context).decide(); }
}
class DoneReader extends Reader {
  override capture(input: DropwiseCompletionInput, fixed: ValidatedTaskDefinition): Captured {
    const context = DropwiseCompletionContext.create(input, fixed), clean = context.actionProgress.clean_progress; check(clean !== null);
    return { definition: context.definition, task: context.task, device: context.device, progress: context.actionProgress, clean };
  }
}
const positioning = new PositionReader(), intake = new IntakeReader();
const readers: Readonly<Record<CleanStage, Reader>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: intake, [CleanStage.Aspirate]: intake, [CleanStage.Settle]: new FilledReader(), [CleanStage.DispenseValve]: new DispenseReader(),
  [CleanStage.ParallelDispense]: new ParallelReader(), [CleanStage.PostLift]: new LiftReader(), [CleanStage.Done]: new DoneReader(),
});
export class DropwisePostCleanDriverContext {
  private constructor(private readonly current: Captured, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static initial(options: DropwisePostCleanDriverOptions, request: DropwisePostCleanDriverRequest, fixed?: ValidatedTaskDefinition): DropwisePostCleanDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = this.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.clean.stage === CleanStage.Inspect || context.clean.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(context.clean.stage)))); return context;
  }
  static read(options: DropwisePostCleanDriverOptions, request: DropwisePostCleanDriverRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): DropwisePostCleanDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const actionProgress = task.value.progress; check(actionProgress?.action === ActionType.Dropwise && !actionProgress.completed && actionProgress.clean_progress !== null);
    let current: Captured;
    try { current = readers[actionProgress.clean_progress.stage].capture({ task, device, now_ms: options.now() }, fixed); }
    catch (error) { if (error instanceof DropwiseIntakeError) throw new CleanDriverError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index && current.clean.node_id === request.identity.node_id);
    return new DropwisePostCleanDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.clean.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { DropwisePostCleanPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof DropwiseIntakeError || error instanceof TransferPositionError) return false; throw error; }
  }
}
