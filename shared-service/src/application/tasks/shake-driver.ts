import { ShakeStage } from "../../../../contracts/src/action-progress.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { ShakeDriverContext } from "./shake-driver-context.js";
import { ShakeDriverStatus as Status, ShakeDriverCode as Code, ShakeDriverError, requireShakeDriver as check } from "./shake-driver-execution.js";
import type { ShakeDriverOptions, ShakeDriverRequest, ShakeDriverResult, ShakeDriverFailure } from "./shake-driver-execution.js";
import { shakeDriverStages } from "./shake-driver-stages.js";
import { ShakePositionExecutor } from "./shake-position-executor.js";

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
    catch (error) { return this.block(error instanceof ShakeDriverError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: ShakeDriverRequest): Promise<ShakeDriverResult> {
    const previous = this.continuation;
    if (previous !== null && (request.task_id !== previous.request.task_id || !sameValue(request.identity, previous.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (previous !== null) this.ready(previous);
    let context: ShakeDriverContext;
    try { context = ShakeDriverContext.read(this.options, request, previous?.definition);
      check(context.task.value.task_version === request.expected_task_version); }
    catch (error) { if (error instanceof ShakeDriverError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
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
      if (step.done) { const next = this.read(context, session, 0, 0); this.continuation = null;
        return { status: Status.Succeeded, task: structuredClone(next.task) }; }
      if (step.waiting) { const next = this.read(context, session, 0, 0); this.continuation = session; this.deadline = step.deadline_at;
        return { status: Status.Waiting, task: structuredClone(next.task), deadline_at: step.deadline_at, remaining_ms: step.remaining_ms }; }
      if (!step.ok) return this.block(step.code);
      context = this.read(context, session, step.task_delta, step.device_delta);
    }
  }
  private block(code: ShakeDriverFailure): ShakeDriverResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
