import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import { completeShakeTaskCommit, ShakeCompletionError } from "./shake-completion.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { WaterPositionError } from "../primitives/position-transition-support.js";
import { ShakeDriverContext } from "./shake-driver-context.js";
import { ShakeDriverStatus as Status, ShakeDriverCode as Code, ShakeDriverError, requireShakeDriver as check } from "./shake-driver-execution.js";
import type { ShakeDriverOptions, ShakeDriverRequest, ShakeDriverResult, ShakeDriverFailure } from "./shake-driver-execution.js";
import { shakeDriverStages } from "./shake-driver-stages.js";
import { ShakePositionExecutor } from "../primitives/position-executors.js";
import { shakeDwellControlChanged } from "./shake-task-control.js";
import { WaterPositionExecutionCode } from "../primitives/water-position-execution.js";

type Session = Readonly<{ request: ShakeDriverRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string }>;
export class ShakeDriver {
  private readonly options: ShakeDriverOptions;
  private readonly executor: ShakePositionExecutor;
  private active = false;
  private blocked: ShakeDriverFailure | null = null;
  private continuation: Session | null = null;
  private stage: ShakeStage | null = null;
  private deadline: string | null = null;
  constructor(options: ShakeDriverOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; this.executor = new ShakePositionExecutor(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  async execute(input: ShakeDriverRequest): Promise<ShakeDriverResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request); }
    catch (error) { return this.block(error instanceof ShakeDriverError || error instanceof ShakeCompletionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: ShakeDriverRequest): Promise<ShakeDriverResult> {
    const previous = this.continuation;
    if (previous !== null && (request.task_id !== previous.request.task_id || !sameValue(request.identity, previous.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (previous !== null) this.ready(previous);
    let context: ShakeDriverContext;
    try { context = ShakeDriverContext.read(this.options, request, previous?.definition);
      check(context.task.value.task_version === request.expected_task_version); }
    catch (error) { if (error instanceof ShakeDriverError || error instanceof WaterPositionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = previous ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation };
    this.ready(session); this.deadline = null; return this.run(context, { ...session, request });
  }
  private ready(session: Session): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private read(context: ShakeDriverContext, session: Session, task_delta: number, device_delta: number): ShakeDriverContext {
    this.ready(session); const next = ShakeDriverContext.read(this.options, session.request, session.definition);
    check(next.task.version === context.task.version + task_delta && next.task.value.task_version === context.task.value.task_version + task_delta
      && next.device.version === context.device.version + device_delta, Code.StateChanged); return next;
  }
  private async run(initial: ShakeDriverContext, session: Session): Promise<ShakeDriverResult> {
    let context = initial;
    for (;;) {
      this.ready(session); this.stage = context.stage;
      const step = await shakeDriverStages[this.stage].run(context, { options: this.options, request: session.request, executor: this.executor });
      if (step.done) return this.complete(this.read(context, session, 0, 0), session);
      const published = this.options.store.readTask(context.task.entity_id);
      const dwellChanged = (step.waiting || (!step.ok && step.code === WaterPositionExecutionCode.AdvanceControlChanged))
        && shakeDwellControlChanged(context.task, published);
      if (dwellChanged) {
        this.ready(session);
        if (published.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task: published };
        if (published.value.status === TaskStatus.Paused) {
          this.continuation = session;
          return { status: Status.Paused, task: published };
        }
        context = this.read(context, session, published.version - context.task.version, 0);
        continue;
      }
      if (step.waiting) { const next = this.read(context, session, 0, 0); this.continuation = session; this.deadline = step.deadline_at;
        return { status: Status.Waiting, task: structuredClone(next.task), deadline_at: step.deadline_at, remaining_ms: step.remaining_ms }; }
      if (!step.ok) return this.block(step.code);
      if (published?.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task: published };
      if (published?.value.status === TaskStatus.Paused) {
        this.continuation = session;
        return { status: Status.Paused, task: published };
      }
      const resumed = step.device_delta === 2 && published?.version === context.task.version + 4;
      context = this.read(context, session, resumed ? 4 : step.task_delta, step.device_delta);
    }
  }
  private async complete(context: ShakeDriverContext, session: Session): Promise<ShakeDriverResult> {
    this.ready(session); const id = this.options.next_id;
    const draft = completeShakeTaskCommit({ task: context.task, device: context.device, now_ms: this.options.now() },
      { commit_id: id(), operation_id: id(), completion_event_id: id(), correlation: session.request.correlation });
    const result = await this.options.store.commit(draft);
    check(result.status === WriteStatus.Durable || result.status === WriteStatus.AlreadyCommitted, Code.CompletionNotDurable);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(matchesPublishedEntity(this.options.store.readTask(context.task.entity_id), draft.changes[0].replacement)
      && matchesPublishedEntity(this.options.store.readDevice(context.device.entity_id), context.device), Code.StateChanged);
    this.continuation = null; this.deadline = null;
    return { status: Status.Succeeded, task: structuredClone(draft.changes[0].replacement), receipt: structuredClone(result.receipt) };
  }
  private block(code: ShakeDriverFailure): ShakeDriverResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
