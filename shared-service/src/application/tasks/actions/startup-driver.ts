import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { StartupStage } from "../../../../../contracts/src/action-progress.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { startupPausedArm } from "./startup-task-control.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { StartupInspectionError } from "../../actions/basic/index.js";
import { StartupArmExecutionStatus } from "./startup-arm-execution.js";
import { StartupArmExecutor } from "./startup-arm-executor.js";
import { StartupDriverContext } from "./startup-driver-context.js";
import { StartupDriverCode as Code, StartupDriverStatus as Status, StartupDriverError, requireStartupDriver as check } from "./startup-driver-execution.js";
import type { StartupDriverFailure, StartupDriverOptions, StartupDriverRequest, StartupDriverResult, StartupDriverState } from "./startup-driver-execution.js";
import { prepareStartupInspectionCommit } from "./startup-inspection-commit.js";

type WaitForControl = (task: SimulationTaskEntity) => Promise<void>;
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
  async execute(input: StartupDriverRequest, waitForControl?: WaitForControl): Promise<StartupDriverResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try {
      let result = await this.start(request, waitForControl);
      while (waitForControl && result.status === Status.Paused && startupPausedArm(result.task)) {
        await waitForControl(result.task);
        const current = this.options.store.readTask(request.task_id);
        if (current?.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task: current };
        if (current?.value.status !== TaskStatus.Running) return result;
        result = await this.start({ ...request, expected_task_version: current.value.task_version }, waitForControl);
      }
      return result;
    }
    catch (error) { return this.block(error instanceof StartupDriverError || error instanceof StartupInspectionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: StartupDriverRequest, waitForControl?: WaitForControl): Promise<StartupDriverResult> {
    let context: StartupDriverContext;
    try {
      context = StartupDriverContext.read(this.options, request); check(context.task.value.task_version === request.expected_task_version);
    } catch (error) {
      if (error instanceof StartupDriverError || error instanceof StartupInspectionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error;
    }
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable);
    const session: Session = { request, definition: context.definition, epoch: gate.storage_epoch, generation: context.device.value.communication_generation };
    this.ready(session); this.stage = StartupStage.Inspect;
    const queried = new Set<DeviceResource>();
    for (let command = context.command; command; command = context.command) {
      if (command.operation === NativeOperation.State) {
        if (queried.has(command.params.resource)) break;
        queried.add(command.params.resource);
      }
      if (command.operation === NativeOperation.Home) queried.delete(DeviceResource.Z);
      this.stage = command.operation === NativeOperation.Enable ? StartupStage.Enable : command.operation === NativeOperation.Home || command.operation === NativeOperation.State ? StartupStage.Reference : StartupStage.Arm;
      const result = await this.executeArm(context, session, waitForControl);
      if (!(result instanceof StartupDriverContext)) return result;
      context = result;
    }
    this.stage = StartupStage.Inspect; return this.inspect(context, session);
  }
  private ready(session: Session): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private async executeArm(context: StartupDriverContext, session: Session, waitForControl?: WaitForControl): Promise<StartupDriverContext | StartupDriverResult> {
    this.ready(session); const id = this.options.next_id;
    const result = await this.arm.execute({ ...session.request, preparation: context.command?.operation !== NativeOperation.Arm, expected_task_version: context.task.value.task_version,
      arm_node_id: id(), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() });
    if (result.status !== StartupArmExecutionStatus.Succeeded) throw new StartupDriverError(result.code);
    let task = this.options.store.readTask(context.task.entity_id);
    if (task && startupPausedArm(task)) {
      await waitForControl?.(task);
      task = this.options.store.readTask(context.task.entity_id);
      if (task && startupPausedArm(task)) return { status: Status.BoundaryPaused, task };
    }
    if (task?.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task };
    const taskDelta = task?.version === context.task.version + 4 ? 4 : 2;
    return this.afterArm(context, session, taskDelta);
  }
  private afterArm(before: StartupDriverContext, session: Session, taskDelta: number): StartupDriverContext {
    this.ready(session); let current: StartupDriverContext;
    try { current = StartupDriverContext.read(this.options, session.request, session.definition); }
    catch (error) {
      if (error instanceof StartupDriverError || error instanceof StartupInspectionError) throw new StartupDriverError(Code.StateChanged); throw error;
    }
    check(current.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged);
    check(current.task.version === before.task.version + taskDelta && current.task.value.task_version === before.task.value.task_version + taskDelta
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
    check(task !== undefined && matchesPublishedEntity(task, draft.changes[0].replacement)
      && matchesPublishedEntity(this.options.store.readDevice(context.device.entity_id), context.device), Code.StateChanged);
    const paused = task.value.status === TaskStatus.Paused; this.stage = paused ? StartupStage.Inspect : StartupStage.Done;
    return paused ? { status: Status.Paused, task: structuredClone(task), receipt: structuredClone(result.receipt) }
      : { status: Status.Succeeded, task: structuredClone(task), receipt: structuredClone(result.receipt) };
  }
  private block(code: StartupDriverFailure): StartupDriverResult { this.blocked = code; return { status: Status.Blocked, code }; }
}
