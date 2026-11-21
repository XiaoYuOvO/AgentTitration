import { isCleanBoundaryStage } from "./clean-boundary-stages.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanContext, StandaloneCleanError } from "../../actions/standalone-clean-context.js";
import { StandaloneCleanPositionContext } from "../../actions/standalone-clean-position.js";
import { StandaloneCleanLiftAfterContext } from "../../actions/standalone-clean-lift-after.js";
import { TransferPositionError } from "../../actions/position-motion.js";
import type { PositionMotionDecision } from "../../actions/position-motion.js";
import { initialStandaloneCleanTask } from "./standalone-clean-start.js";
import { StandaloneCleanCompletionContext } from "./standalone-clean-completion-context.js";
import { StandaloneCleanPositionQueryContext } from "./standalone-clean-position-query.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { CleanDriverError, CleanDriverCode as Code, requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverOptions } from "./clean-driver-execution.js";
import type { StandaloneCleanDriverRequest } from "./standalone-clean-driver-execution.js";

type Input = StandaloneCleanContext & Readonly<{ now_ms: number }>;
class Reader {
  validate(_context: Input): void {}
  position(_context: Input): PositionMotionDecision { throw new CleanDriverError(Code.InvalidState); }
}
class PositionReader extends Reader { override position(context: Input) { return StandaloneCleanPositionContext.create(context, context.definition).decide(); } }
class LiftReader extends Reader { override position(context: Input) { return StandaloneCleanLiftAfterContext.create(context, context.definition).decide(); } }
class DoneReader extends Reader { override validate(context: Input) { StandaloneCleanCompletionContext.create(context); } }
const positioning = new PositionReader(), liquid = new Reader();
const readers: Readonly<Record<CleanStage, Reader>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: liquid, [CleanStage.Aspirate]: liquid, [CleanStage.Settle]: liquid, [CleanStage.DispenseValve]: liquid,
  [CleanStage.ParallelDispense]: liquid, [CleanStage.PostLift]: new LiftReader(), [CleanStage.Done]: new DoneReader(),
});
export class StandaloneCleanDriverContext {
  private constructor(private readonly current: Input) { Object.freeze(this); }
  get definition() { return this.current.definition; }
  get task() { return this.current.task; }
  get device() { return this.current.device; }
  get progress() { return this.current.progress; }
  get clean() { return this.current.progress; }
  get now_ms() { return this.current.now_ms; }
  static initial(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed?: ValidatedTaskDefinition): StandaloneCleanDriverContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id), fixed); check(captured !== undefined);
    const context = StandaloneCleanDriverContext.read(options, request, captured.definition, captured.task);
    const stage = context.clean.stage;
    check(context.task.value.task_version === request.expected_task_version && (stage === CleanStage.Inspect || stage === CleanStage.Settle
      || (fixed !== undefined && isCleanBoundaryStage(stage))));
    return context;
  }
  static read(options: CleanDriverOptions, request: StandaloneCleanDriverRequest, fixed: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): StandaloneCleanDriverContext {
    const task = source, device = options.store.readDevice(options.device_id); check(task !== null && device !== null);
    let base: StandaloneCleanContext;
    try {
      const current = fixed.current(task); check(current !== undefined);
      base = StandaloneCleanContext.create({ task: initialStandaloneCleanTask(current, device, request.identity.node_id, options.now()), device }, fixed);
    }
    catch (error) { if (error instanceof StandaloneCleanError || error instanceof WaterPositionError) throw new CleanDriverError(Code.InvalidState); throw error; }
    check(base.progress.action_id === request.identity.action_id
      && base.progress.action_index === request.identity.action_index && base.progress.node_id === request.identity.node_id);
    const current = { ...base, now_ms: options.now() };
    try { readers[base.progress.stage].validate(current); }
    catch (error) { if (error instanceof StandaloneCleanError) throw new CleanDriverError(Code.InvalidState); throw error; }
    return new StandaloneCleanDriverContext(current);
  }
  positionDecision(): PositionMotionDecision { return readers[this.clean.stage].position(this.current); }
  canQueryPosition(): boolean {
    try { StandaloneCleanPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError || error instanceof StandaloneCleanError || error instanceof TransferPositionError) return false; throw error; }
  }
}
