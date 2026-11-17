import { StartupStage } from "../../../../contracts/src/action-progress.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { StartupInspectionError } from "../actions/startup-inspection-context.js";
import { StartupArmExecutionStatus } from "./startup-arm-execution.js";
import { StartupArmExecutor } from "./startup-arm-executor.js";
import { StartupDriverContext } from "./startup-driver-context.js";
import { StartupDriverCode as Code, StartupDriverStatus as Status, StartupDriverError, requireStartupDriver as check } from "./startup-driver-execution.js";
import type { StartupDriverFailure, StartupDriverOptions, StartupDriverRequest, StartupDriverResult, StartupDriverState } from "./startup-driver-execution.js";
import { prepareStartupInspectionCommit } from "./startup-inspection-commit.js";

type Session = Readonly<{ request: StartupDriverRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string | null }>;
export class StartupDriver {
  private readonly options: StartupDriverOptions;
  private readonly arm: StartupArmExecutor;
  private active = false;
  private blocked: StartupDriverFailure | null = null;
  private stage: StartupStage | null = null;
  constructor(options: StartupDriverOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; this.arm = new StartupArmExecutor(this.options);
  }
  status(): StartupDriverState { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage }; }
  async execute(input: StartupDriverRequest): Promise<StartupDriverResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request); }
    catch (error) { return this.block(error instanceof StartupDriverError || error instanceof StartupInspectionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: StartupDriverRequest): Promise<StartupDriverResult> {
    let context: StartupDriverContext;
    try {
      context = StartupDriverContext.read(this.options, request); check(context.task.value.task_version === request.expected_task_version);
    } catch (error) {
      if (error instanceof StartupDriverError || error instanceof StartupInspectionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error;
    }
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable);
    const session: Session = { request, definition: context.definition, epoch: gate.storage_epoch, generation: context.device.value.communication_generation };
    this.ready(session); this.stage = StartupStage.Inspect;
    if (context.needsArm) { this.stage = StartupStage.Arm; context = await this.prepareArm(context, session); }
    this.stage = StartupStage.Inspect; return this.inspect(context, session);
  }
  private ready(session: Session): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private async prepareArm(context: StartupDriverContext, session: Session): Promise<StartupDriverContext> {
    this.ready(session); const id = this.options.next_id;
    const result = await this.arm.execute({ ...session.request, expected_task_version: context.task.value.task_version,
      arm_node_id: id(), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() });
    if (result.status !== StartupArmExecutionStatus.Succeeded) throw new StartupDriverError(result.code);
    return this.afterArm(context, session);
  }
  private afterArm(before: StartupDriverContext, session: Session): StartupDriverContext {
    this.ready(session); let current: StartupDriverContext;
    try { current = StartupDriverContext.read(this.options, session.request, session.definition); }
    catch (error) {
      if (error instanceof StartupDriverError || error instanceof StartupInspectionError) throw new StartupDriverError(Code.StateChanged); throw error;
    }
    check(current.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged);
    check(current.task.version === before.task.version + 2 && current.task.value.task_version === before.task.value.task_version + 2
      && current.device.version === before.device.version + 2, Code.StateChanged); return current;
  }
  private async inspect(context: StartupDriverContext, session: Session): Promise<StartupDriverResult> {
    this.ready(session); const id = this.options.next_id;
    const draft = prepareStartupInspectionCommit(context.input, { commit_id: id(), operation_id: id(), pause_id: id(),
      parent_node_id: session.request.identity.node_id, correlation: session.request.correlation });
    const result = await this.options.store.commit(draft);
    check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), Code.InspectionNotDurable);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged);
    const task = session.definition.current(this.options.store.readTask(context.task.entity_id));
    check(task !== undefined && sameValue(task, draft.changes[0].replacement)
      && sameValue(this.options.store.readDevice(context.device.entity_id), context.device), Code.StateChanged);
    const paused = task.value.status === TaskStatus.Paused; this.stage = paused ? StartupStage.Inspect : StartupStage.Done;
    return paused ? { status: Status.Paused, task: structuredClone(task), receipt: structuredClone(result.receipt) }
      : { status: Status.Succeeded, task: structuredClone(task), receipt: structuredClone(result.receipt) };
  }
  private block(code: StartupDriverFailure): StartupDriverResult { this.blocked = code; return { status: Status.Blocked, code }; }
}
