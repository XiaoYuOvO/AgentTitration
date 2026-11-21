import { TransferLifecyclePublisher } from "./transfer-lifecycle-publisher.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import type { DropwiseLifecycleDraft } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { WaterExecutionStatus } from "./water-execution.js";
import { settledPumpControl } from "../core/dispense-driver.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwiseDriverContext } from "./dropwise-driver-context.js";
import { DropwiseExecutionError, DropwiseExecutionStatus, DropwiseExecutionCode as Code, requireDropwiseExecution as check } from "./dropwise-execution.js";
import { CleanDriverStatus } from "../cleaning/clean-driver-execution.js";
import type { DropwiseExecutionRequest, DropwiseExecutorOptions } from "./dropwise-execution.js";
import { DeliveredPostCleanDriver } from "../cleaning/clean-drivers.js";
import { DropwiseIntakeDriver } from "./dropwise-intake-driver.js";
import { DropwiseDispenseDriver } from "./dropwise-dispense-driver.js";

export type DropwiseDriverSession = Readonly<{ request: DropwiseExecutionRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string;
  wait_for_control?: (task: SimulationTaskEntity) => Promise<void> }>;
export type DropwiseChildResult = Readonly<{ waiting: true; task: SimulationTaskEntity; deadline_at: string; remaining_ms: number }>
  | Readonly<{ waiting: false; context: DropwiseDriverContext }>
  | Readonly<{ control: { status: DropwiseExecutionStatus.BoundaryPaused | DropwiseExecutionStatus.Cancelled; task: SimulationTaskEntity } }>;
type Child = Pick<DropwiseIntakeDriver, "execute"> | Pick<DropwiseDispenseDriver, "execute"> | Pick<DeliveredPostCleanDriver, "execute">;
export class DropwiseDriverRuntime extends TransferLifecyclePublisher<DropwiseLifecycleDraft, Code, DropwiseDriverSession, DropwiseDriverContext> {
  readonly intake: DropwiseIntakeDriver;
  readonly dispense: DropwiseDispenseDriver;
  readonly postClean: DeliveredPostCleanDriver;
  constructor(options: DropwiseExecutorOptions) {
    super(options, Code, check);
    this.intake = new DropwiseIntakeDriver(this.options); this.dispense = new DropwiseDispenseDriver(this.options);
    this.postClean = new DeliveredPostCleanDriver(this.options);
  }
  read(session: DropwiseDriverSession): DropwiseDriverContext {
    this.ready(session); const context = DropwiseDriverContext.read(this.options, session.request, session.definition);
    check(context.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged); return context;
  }
  identity(session: DropwiseDriverSession) { return { commit_id: this.options.next_id(), operation_id: this.options.next_id(), parent_node_id: session.request.identity.node_id, correlation: session.request.correlation }; }
  input(context: DropwiseDriverContext) {
    const inventories = context.definition.snapshot.sources.flatMap(source => { const value = this.options.store.readInventory(source.source_id); return value === null ? [] : [value]; });
    return { task: context.task, device: context.device, now_ms: this.options.now(), inventories };
  }
  async child(context: DropwiseDriverContext, session: DropwiseDriverSession, actor: Child, request = context.childRequest(session.request)): Promise<DropwiseChildResult> {
    this.ready(session);
    const wait = session.wait_for_control;
    const result = wait && (actor === this.intake || actor === this.dispense)
      ? await actor.execute(request, settledPumpControl(id => this.options.store.readTask(id), () => this.ready(session), wait))
      : await actor.execute(request);
    if ("code" in result) throw new DropwiseExecutionError(result.code);
    if (result.status === CleanDriverStatus.Paused || result.status === CleanDriverStatus.Cancelled
      || result.status === WaterExecutionStatus.Paused || result.status === WaterExecutionStatus.Cancelled) {
      check(matchesPublishedEntity(this.options.store.readTask(context.task.entity_id), result.task), Code.StateChanged);
      const status = result.status === CleanDriverStatus.Paused || result.status === WaterExecutionStatus.Paused
        ? DropwiseExecutionStatus.BoundaryPaused : DropwiseExecutionStatus.Cancelled;
      return { control: { status, task: result.task } };
    }
    const current = this.read(session); check(matchesPublishedEntity(current.task, result.task), Code.StateChanged);
    if ("deadline_at" in result) return { waiting: true, task: current.task, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms };
    check(current.task.version > context.task.version, Code.StateChanged); return { waiting: false, context: current };
  }
}
