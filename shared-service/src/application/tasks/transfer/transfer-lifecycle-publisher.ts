import type { AddLifecycleDraft } from "../../../../../contracts/src/add-lifecycle-commit.js";
import type { DropwiseLifecycleDraft } from "../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { AddExecutionCode } from "./add-execution.js";
import type { DropwiseExecutionCode } from "./dropwise-execution.js";
import type { WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

type Session = Readonly<{ definition: ValidatedTaskDefinition; epoch: number; generation: string }>;
type Context = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
type PublicationCodes<C> = Readonly<{ StorageEpochChanged: C; CommunicationGenerationChanged: C; LifecycleNotDurable: C; StateChanged: C }>;

export abstract class TransferLifecyclePublisher<Draft extends AddLifecycleDraft | DropwiseLifecycleDraft, C extends AddExecutionCode | DropwiseExecutionCode,
  DriverSession extends Session, DriverContext extends Context> {
  readonly options: WaterDispenseExecutorOptions;
  protected constructor(options: WaterDispenseExecutorOptions, private readonly codes: PublicationCodes<C>,
    private readonly check: (condition: boolean, code?: C) => asserts condition) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }

  ready(session: DriverSession): void {
    const gate = this.options.authorization();
    this.check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, this.codes.StorageEpochChanged);
    this.check(this.options.device.snapshot().communication_generation === session.generation, this.codes.CommunicationGenerationChanged);
  }

  async publish(context: DriverContext, session: DriverSession, draft: Draft) {
    this.ready(session);
    const result = await this.options.store.commit(draft);
    this.check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), this.codes.LifecycleNotDurable);
    this.ready(session);
    this.check(result.receipt.storage_epoch === session.epoch, this.codes.StorageEpochChanged);
    const task = session.definition.current(this.options.store.readTask(context.task.entity_id));
    this.check(task !== undefined);
    this.check(matchesPublishedEntity(task, draft.changes[0].replacement)
      && matchesPublishedEntity(this.options.store.readDevice(context.device.entity_id), draft.changes[1]?.replacement ?? context.device), this.codes.StateChanged);
    return { task, receipt: result.receipt } as const;
  }
}
