import type { ActionType } from "../../../../../contracts/src/plan.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { cleanPausedBoundary } from "./standalone-clean-task-control.js";
import { addPausedCleanBoundary } from "../transfer/add-clean-task-control.js";
import { dropwisePausedCleanBoundary } from "../transfer/dropwise-clean-task-control.js";
import { cleanSettlesControl } from "./clean-boundary-stages.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { CleanDriverStatus as Status, CleanDriverCode as Code, CleanDriverError, requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverAction, CleanDriverOptions, CleanDriverRequest, CleanDriverResult, CleanDriverFailure } from "./clean-driver-execution.js";
import type { CleanDriverContext, CleanDriverExecutors, CleanDriverScope } from "./clean-driver-scope.js";
import type { CleanDriverStep } from "./clean-driver-stages.js";
import type { WaterDispensePositionAnchor } from "../transfer/water-dispense-execution.js";

type Session<A extends CleanDriverAction> = Readonly<{ request: CleanDriverRequest<A>; definition: ValidatedTaskDefinition; epoch: number; generation: string;
  anchor: WaterDispensePositionAnchor | null }>;
export class CleanDriver<A extends CleanDriverAction = ActionType.Add> {
  private readonly options: CleanDriverOptions;
  private readonly executors: CleanDriverExecutors<A>;
  private active = false;
  private blocked: CleanDriverFailure | null = null;
  private stage: CleanStage | null = null;
  private continuation: Session<A> | null = null;
  private deadline: string | null = null;
  constructor(options: CleanDriverOptions, private readonly scope: CleanDriverScope<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; this.executors = scope.executors(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  async execute(input: CleanDriverRequest<A>): Promise<CleanDriverResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request); }
    catch (error) { return this.block(error instanceof CleanDriverError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: CleanDriverRequest<A>): Promise<CleanDriverResult> {
    if (this.continuation !== null && (request.task_id !== this.continuation.request.task_id || !sameValue(request.identity, this.continuation.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (this.continuation !== null) this.assertReady(this.continuation);
    let context: CleanDriverContext<A>;
    try { context = this.scope.initial(this.options, request, this.continuation?.definition); }
    catch (error) { if (error instanceof CleanDriverError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = this.continuation ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation, anchor: null };
    this.assertReady(session); this.deadline = null; return this.run(context, { ...session, request });
  }
  private assertReady(session: Session<A>): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private read(context: CleanDriverContext<A>, session: Session<A>, task_delta: number, device_delta: number) {
    this.assertReady(session); const next = this.scope.read(this.options, session.request, session.definition);
    check(next.task.version === context.task.version + task_delta && next.task.value.task_version === context.task.value.task_version + task_delta
      && next.device.version === context.device.version + device_delta, Code.StateChanged); return next;
  }
  private async run(initial: CleanDriverContext<A>, session: Session<A>): Promise<CleanDriverResult> {
    let context = initial, anchor = session.anchor;
    for (;;) {
      this.assertReady(session); this.stage = context.clean.stage;
      const step: CleanDriverStep = await this.scope.stages[this.stage].run(context, { options: this.options, request: session.request, storage_epoch: session.epoch, anchor, ...this.executors });
      if (step.done) { const next = this.read(context, session, 0, 0); check(anchor !== null, Code.StateChanged); this.continuation = null;
        return { status: Status.Succeeded, task: structuredClone(next.task), position_anchor: structuredClone(anchor) }; }
      if (step.waiting) { const next = this.read(context, session, 0, 0); this.continuation = { ...session, anchor }; this.deadline = step.deadline_at;
        return { status: Status.Waiting, task: structuredClone(next.task), deadline_at: step.deadline_at, remaining_ms: step.remaining_ms }; }
      if (!step.ok) return this.block(step.code);
      const published = this.options.store.readTask(context.task.entity_id);
      if (published?.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task: published };
      if (published && (cleanPausedBoundary(published) || addPausedCleanBoundary(published) || dropwisePausedCleanBoundary(published))) {
        this.continuation = { ...session, anchor: step.anchor };
        return { status: Status.Paused, task: published };
      }
      const resumed = step.task_delta === 2 && cleanSettlesControl(context.clean.stage) && published?.version === context.task.version + 4;
      context = this.read(context, session, resumed ? 4 : step.task_delta, step.device_delta); anchor = step.anchor;
    }
  }
  private block(code: CleanDriverFailure): CleanDriverResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
