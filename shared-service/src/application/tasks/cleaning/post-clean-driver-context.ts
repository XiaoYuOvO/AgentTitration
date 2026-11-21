import { isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddPostCleanContext, PostCleanPositionContext } from "../../actions/post-clean-position.js";
import { PostCleanPostLiftContext } from "../../actions/post-clean-lift-after.js";
import { CleanPositionError } from "../../actions/pre-clean-context.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { AddCompletionContext } from "../transfer/add-completion-context.js";
import type { AddCompletionInput } from "../transfer/add-completion-context.js";
import { AddIntakeError } from "../transfer/add-intake-context.js";
import { CleanPositionQueryContext } from "./clean-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { PostCleanDriverError, requirePostCleanDriver as check, PostCleanDriverCode as Code } from "./post-clean-driver-execution.js";
import type { PostCleanDriverRequest, PostCleanDriverOptions } from "./post-clean-driver-execution.js";

type Captured = Pick<AddPostCleanContext, "definition" | "task" | "device" | "progress" | "clean">;
abstract class Reader {
  abstract capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition): Captured;
  position(_context: Captured): PositionMotionDecision { throw new PostCleanDriverError(Code.InvalidState); }
}
class PositionReader extends Reader {
  override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) { return AddPostCleanContext.create(input, fixed); }
  override position(context: Captured) { return PostCleanPositionContext.fromParent(context).decide(); }
}
class IntakeReader extends Reader { override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) { return AddPostCleanContext.createIntake(input, fixed); } }
class FilledReader extends Reader { override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) { return AddPostCleanContext.createFilled(input, fixed); } }
class DispenseReader extends Reader { override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) { return AddPostCleanContext.createDispenseValve(input, fixed); } }
class ParallelReader extends Reader { override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) { return AddPostCleanContext.createParallel(input, fixed); } }
class LiftReader extends Reader {
  override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition) {
    const clean = input.task.value.progress?.action === ActionType.Add ? input.task.value.progress.clean_progress : null; check(clean !== null);
    return clean.cycle_index + 1 < clean.cycle_count ? AddPostCleanContext.createCycle(input, fixed) : AddPostCleanContext.createPostLift(input, fixed);
  }
  override position(context: Captured) { return PostCleanPostLiftContext.fromParent(context).decide(); }
}
class DoneReader extends Reader {
  override capture(input: AddCompletionInput, fixed: ValidatedTaskDefinition): Captured {
    const context = AddCompletionContext.create(input, fixed), clean = context.actionProgress.clean_progress; check(clean !== null);
    return { definition: context.definition, task: context.task, device: context.device, progress: context.actionProgress, clean };
  }
}
const positioning = new PositionReader(), intake = new IntakeReader();
const readers: Readonly<Record<CleanStage, Reader>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: intake, [CleanStage.Aspirate]: intake, [CleanStage.Settle]: new FilledReader(), [CleanStage.DispenseValve]: new DispenseReader(),
  [CleanStage.ParallelDispense]: new ParallelReader(), [CleanStage.PostLift]: new LiftReader(), [CleanStage.Done]: new DoneReader(),
});
export class PostCleanDriverContext {
  private constructor(private readonly current: Captured, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static initial(options: PostCleanDriverOptions, request: PostCleanDriverRequest, fixed?: ValidatedTaskDefinition): PostCleanDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = PostCleanDriverContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.clean.stage === CleanStage.Inspect || context.clean.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(context.clean.stage)))); return context;
  }
  static read(options: PostCleanDriverOptions, request: PostCleanDriverRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): PostCleanDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    const actionProgress = task.value.progress; check(actionProgress?.action === ActionType.Add && !actionProgress.completed && actionProgress.clean_progress !== null);
    let current: Captured;
    try { current = readers[actionProgress.clean_progress.stage].capture({ task, device, now_ms: options.now() }, fixed); }
    catch (error) { if (error instanceof CleanPositionError || error instanceof AddIntakeError) throw new PostCleanDriverError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id && current.progress.action_index === request.identity.action_index && current.clean.node_id === request.identity.node_id);
    return new PostCleanDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.clean.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { CleanPositionQueryContext.createPost(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof CleanPositionError || error instanceof TransferPositionError) return false; throw error; }
  }
}
