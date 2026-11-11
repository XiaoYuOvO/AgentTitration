import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { PostCleanDriverContext } from "./post-clean-driver-context.js";
import { PostCleanDriverStatus as Status, PostCleanDriverCode as Code, PostCleanDriverError, requirePostCleanDriver as check } from "./post-clean-driver-execution.js";
import type { PostCleanDriverOptions, PostCleanDriverRequest, PostCleanDriverResult, PostCleanDriverFailure } from "./post-clean-driver-execution.js";
import { postCleanStages } from "./post-clean-driver-stages.js";
import type { PostCleanStep, PostCleanServices } from "./post-clean-driver-stages.js";
import type { WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "./post-clean-position-executor.js";
import { PostCleanLiftAfterExecutor } from "./post-clean-lift-after-executor.js";
import { PostCleanIntakeValveExecutor } from "./post-clean-intake-valve-executor.js";
import { PostCleanDispenseValveExecutor } from "./post-clean-dispense-valve-executor.js";
import { PostCleanIntakePumpExecutor } from "./post-clean-intake-pump-executor.js";
import { PostCleanParallelPumpExecutor } from "./post-clean-parallel-pump-executor.js";
import { PostCleanWaitExecutor } from "./post-clean-wait-executor.js";
import { preparePostCleanCycleCommit } from "./post-clean-cycle.js";

type Session = Readonly<{ request: PostCleanDriverRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string }>;
type Executors = Pick<PostCleanServices, "position" | "query" | "intakeValve" | "dispenseValve" | "intake" | "parallel" | "wait">;
export class PostCleanDriver {
  private readonly options: PostCleanDriverOptions;
  private readonly executors: Executors;
  private active = false;
  private blocked: PostCleanDriverFailure | null = null;
  private stage: CleanStage | null = null;
  private continuation: Session | null = null;
  private deadline: string | null = null;
  constructor(options: PostCleanDriverOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; const position = new PostCleanPositionExecutor(this.options);
    this.executors = { position: Object.freeze({ [CleanStage.Inspect]: position, [CleanStage.Lift]: position, [CleanStage.Waste]: position, [CleanStage.Lower]: position,
      [CleanStage.LiftAfter]: new PostCleanLiftAfterExecutor(this.options) }), query: new PostCleanPositionQueryExecutor(this.options),
      intakeValve: new PostCleanIntakeValveExecutor(this.options), dispenseValve: new PostCleanDispenseValveExecutor(this.options),
      intake: new PostCleanIntakePumpExecutor(this.options), parallel: new PostCleanParallelPumpExecutor(this.options), wait: new PostCleanWaitExecutor(this.options) };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  async execute(input: PostCleanDriverRequest): Promise<PostCleanDriverResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request); }
    catch (error) { return this.block(error instanceof PostCleanDriverError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: PostCleanDriverRequest): Promise<PostCleanDriverResult> {
    if (this.continuation !== null && (request.task_id !== this.continuation.request.task_id || !sameValue(request.identity, this.continuation.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (this.continuation !== null) this.ready(this.continuation);
    let context: PostCleanDriverContext;
    try { context = PostCleanDriverContext.initial(this.options, request, this.continuation?.definition); }
    catch (error) { if (error instanceof PostCleanDriverError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = this.continuation ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation };
    this.ready(session); this.deadline = null; return this.run(context, { ...session, request });
  }
  private ready(session: Session): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private read(context: PostCleanDriverContext, session: Session, task_delta: number, device_delta: number) {
    this.ready(session); const next = PostCleanDriverContext.read(this.options, session.request, session.definition);
    check(next.task.version === context.task.version + task_delta && next.task.value.task_version === context.task.value.task_version + task_delta
      && next.device.version === context.device.version + device_delta, Code.StateChanged); return next;
  }
  private async cycle(context: PostCleanDriverContext, session: Session): Promise<PostCleanStep> {
    this.ready(session); const inventory = this.options.store.readInventory(context.definition.snapshot.bindings.syringe_clean); check(inventory !== null);
    const id = this.options.next_id, draft = preparePostCleanCycleCommit({ task: context.task, device: context.device, inventories: [inventory], now_ms: this.options.now() },
      { commit_id: id(), operation_id: id(), parent_node_id: context.progress.node_id, clean_node_id: context.clean.node_id, correlation: session.request.correlation });
    const result = await this.options.store.commit(draft);
    check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), Code.CycleNotDurable);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged);
    return { done: false, waiting: false, ok: true, task_delta: 1, device_delta: 0, anchor: null };
  }
  private async run(initial: PostCleanDriverContext, session: Session): Promise<PostCleanDriverResult> {
    let context = initial, anchor: WaterDispensePositionAnchor | null = null;
    for (;;) {
      this.ready(session); this.stage = context.clean.stage;
      const step: PostCleanStep = await postCleanStages[this.stage].run(context, { options: this.options, request: session.request, anchor, ...this.executors, cycle: current => this.cycle(current, session) });
      if (step.done) { const next = this.read(context, session, 0, 0); check(anchor !== null, Code.StateChanged); this.continuation = null;
        return { status: Status.Succeeded, task: structuredClone(next.task), position_anchor: structuredClone(anchor) }; }
      if (step.waiting) { const next = this.read(context, session, 0, 0); this.continuation = session; this.deadline = step.deadline_at;
        return { status: Status.Waiting, task: structuredClone(next.task), deadline_at: step.deadline_at, remaining_ms: step.remaining_ms }; }
      if (!step.ok) return this.block(step.code);
      context = this.read(context, session, step.task_delta, step.device_delta); anchor = step.anchor;
    }
  }
  private block(code: PostCleanDriverFailure): PostCleanDriverResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
