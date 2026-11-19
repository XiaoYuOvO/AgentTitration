import type { AddLifecycleCommit } from "../../../../contracts/src/add-lifecycle-commit.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { WaterExecutionStatus } from "./water-execution.js";
import type { SettledPumpControl } from "./dispense-driver.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { sameValue } from "../../domain/collections.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { AddDriverContext } from "./add-driver-context.js";
import { AddExecutionError, AddExecutionStatus, AddExecutionCode as Code, requireAddExecution as check } from "./add-execution.js";
import type { AddExecutionRequest, AddExecutorOptions } from "./add-execution.js";
import { CleanDriverStatus } from "./clean-driver-execution.js";
import type { CleanDriver } from "./clean-driver.js";
import { PreCleanDriver } from "./pre-clean-driver.js";
import { PostCleanDriver } from "./post-clean-driver.js";
import { AddIntakeDriver } from "./add-intake-driver.js";
import { AddDispenseDriver } from "./add-dispense-driver.js";
import { CleanPositionExecutor } from "./clean-position-executor.js";

export type AddDriverSession = Readonly<{ request: AddExecutionRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string;
  wait_for_control?: (task: SimulationTaskEntity) => Promise<void> }>;
export type AddChildResult = Readonly<{ waiting: true; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ waiting: false; context: AddDriverContext }>
  | Readonly<{ control: { status: AddExecutionStatus.BoundaryPaused | AddExecutionStatus.Cancelled; task: SimulationTaskEntity } }>;
type Child = Pick<CleanDriver, "execute"> | Pick<AddIntakeDriver, "execute">;
export class AddDriverRuntime {
  readonly options: AddExecutorOptions;
  readonly pre: PreCleanDriver;
  readonly post: PostCleanDriver;
  readonly intake: AddIntakeDriver;
  readonly dispense: AddDispenseDriver;
  private readonly position: CleanPositionExecutor;
  constructor(options: AddExecutorOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    this.pre = new PreCleanDriver(this.options); this.post = new PostCleanDriver(this.options); this.intake = new AddIntakeDriver(this.options);
    this.dispense = new AddDispenseDriver(this.options); this.position = new CleanPositionExecutor(this.options);
  }
  ready(session: AddDriverSession): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  read(session: AddDriverSession): AddDriverContext {
    this.ready(session); const context = AddDriverContext.read(this.options, session.request, session.definition);
    check(context.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged); return context;
  }
  identity(session: AddDriverSession) { return { commit_id: this.options.next_id(), operation_id: this.options.next_id(), parent_node_id: session.request.identity.node_id, correlation: session.request.correlation }; }
  input(context: AddDriverContext) {
    const inventories = context.definition.snapshot.sources.flatMap(source => { const value = this.options.store.readInventory(source.source_id); return value === null ? [] : [value]; });
    return { task: context.task, device: context.device, now_ms: this.options.now(), inventories };
  }
  async publish(context: AddDriverContext, session: AddDriverSession, draft: AddLifecycleCommit): Promise<Readonly<{ task: SimulationTaskEntity; receipt: DurableReceipt }>> {
    this.ready(session); const result = await this.options.store.commit(draft);
    check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), Code.LifecycleNotDurable);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged);
    const task = session.definition.current(this.options.store.readTask(context.task.entity_id)); check(task !== undefined);
    check(sameValue(task, draft.changes[0].replacement) && sameValue(this.options.store.readDevice(context.device.entity_id), draft.changes[1]?.replacement ?? context.device), Code.StateChanged);
    return { task, receipt: result.receipt };
  }
  async child(context: AddDriverContext, session: AddDriverSession, actor: Child): Promise<AddChildResult> {
    this.ready(session); const result = await actor.execute(context.childRequest(session.request));
    if ("code" in result) throw new AddExecutionError(result.code);
    if (result.status === CleanDriverStatus.Paused || result.status === CleanDriverStatus.Cancelled) {
      check(sameValue(this.options.store.readTask(context.task.entity_id), result.task), Code.StateChanged);
      const status = result.status === CleanDriverStatus.Paused ? AddExecutionStatus.BoundaryPaused : AddExecutionStatus.Cancelled;
      return { control: { status, task: result.task } };
    }
    const current = this.read(session); check(sameValue(current.task, result.task), Code.StateChanged);
    if (result.status === CleanDriverStatus.Waiting) return { waiting: true, task: current.task, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms };
    check(current.task.version > context.task.version, Code.StateChanged); return { waiting: false, context: current };
  }
  async pumpChild(context: AddDriverContext, session: AddDriverSession, actor: AddIntakeDriver | AddDispenseDriver): Promise<AddChildResult> {
    this.ready(session);
    const request = context.childRequest(session.request);
    const result = session.wait_for_control
      ? await actor.execute(request, this.afterPump(session, session.wait_for_control)) : await actor.execute(request);
    if ("code" in result) throw new AddExecutionError(result.code);
    if (!("position_anchor" in result)) {
      const status = result.status === WaterExecutionStatus.Paused ? AddExecutionStatus.BoundaryPaused : AddExecutionStatus.Cancelled;
      return { control: { status, task: result.task } };
    }
    const current = this.read(session);
    check(sameValue(current.task, result.task) && current.task.version > context.task.version, Code.StateChanged);
    return { waiting: false, context: current };
  }
  private afterPump(session: AddDriverSession, wait: NonNullable<AddDriverSession["wait_for_control"]>): SettledPumpControl {
    return async (before, receipt) => {
      this.ready(session);
      let task = this.options.store.readTask(before.entity_id);
      if (task?.value.status === TaskStatus.Paused) {
        await wait(task);
        task = this.options.store.readTask(before.entity_id);
        if (task?.value.status === TaskStatus.Paused) return { status: WaterExecutionStatus.Paused, task, receipt };
      }
      if (task?.value.status === TaskStatus.Cancelled) return { status: WaterExecutionStatus.Cancelled, task, receipt };
      this.ready(session);
      return task?.version === before.version + 4 ? 4 : 2;
    };
  }
  async advance(context: AddDriverContext, session: AddDriverSession): Promise<AddDriverContext> {
    this.ready(session); const result = await this.position.advance({ ...context.childRequest(session.request), operation_id: this.options.next_id(), commit_id: this.options.next_id() });
    if ("code" in result) throw new AddExecutionError(result.code);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged); const current = this.read(session);
    check(current.task.version === context.task.version + 1 && current.task.value.task_version === context.task.value.task_version + 1 && sameValue(current.device, context.device), Code.StateChanged); return current;
  }
}
