import { isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { AddCleanPositionContext } from "../../actions/clean-position.js";
import { AddPreCleanContext, CleanPositionError } from "../../actions/pre-clean-context.js";
import type { PreCleanInput } from "../../actions/pre-clean-context.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { CleanDriverError, CleanDriverCode as Code, requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverOptions, CleanDriverRequest } from "./clean-driver-execution.js";
import type { CleanDriverContext } from "./clean-driver-scope.js";
import { CleanPositionQueryContext } from "./clean-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";

type Captured = Pick<AddPreCleanContext, "definition" | "task" | "device" | "progress" | "clean">;
class Reader {
  capture(input: PreCleanInput, fixed: ValidatedTaskDefinition): Captured { return AddPreCleanContext.create(input, fixed); }
  position(_context: Captured): PositionMotionDecision { throw new CleanDriverError(Code.InvalidState); }
}
class PositionReader extends Reader {
  override capture(input: PreCleanInput, fixed: ValidatedTaskDefinition) { return AddCleanPositionContext.create(input, fixed); }
  override position(context: Captured) { return AddCleanPositionContext.create(context, context.definition).decide(); }
}
class DoneReader extends PositionReader {
  override capture(input: PreCleanInput, fixed: ValidatedTaskDefinition) {
    const context = super.capture(input, fixed); check(context.decide().kind === TransferPositionDecisionKind.Advance); return context;
  }
}
const positioning = new PositionReader(), general = new Reader();
const readers: Readonly<Record<CleanStage, Reader>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: general, [CleanStage.Aspirate]: general, [CleanStage.Settle]: general, [CleanStage.DispenseValve]: general,
  [CleanStage.ParallelDispense]: general, [CleanStage.PostLift]: positioning, [CleanStage.Done]: new DoneReader(),
});
export class PreCleanDriverContext implements CleanDriverContext {
  private constructor(private readonly current: Captured, readonly now_ms: number) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static initial(options: CleanDriverOptions, request: CleanDriverRequest, fixed?: ValidatedTaskDefinition): PreCleanDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = PreCleanDriverContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && (context.clean.stage === CleanStage.Inspect || context.clean.stage === CleanStage.Settle || (fixed !== undefined && isCleanBoundaryStage(context.clean.stage)))); return context;
  }
  static read(options: CleanDriverOptions, request: CleanDriverRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): PreCleanDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    let current: Captured;
    try { const context = AddPreCleanContext.create({ task, device }, fixed); current = readers[context.clean.stage].capture(context, fixed); }
    catch (error) { if (error instanceof CleanPositionError) throw new CleanDriverError(Code.InvalidState); throw error; }
    check(current.progress.action_id === request.identity.action_id
      && current.progress.action_index === request.identity.action_index && current.clean.node_id === request.identity.node_id);
    return new PreCleanDriverContext(current, options.now());
  }
  positionDecision(): PositionMotionDecision { return readers[this.clean.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { CleanPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof CleanPositionError || error instanceof TransferPositionError) return false; throw error; }
  }
}
