import type { AddLifecycleDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { DropwiseLifecycleDraft } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import { WriteStatus } from "../../../../../../contracts/src/journal.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { matchesPublishedEntity } from "../../../../domain/published-entity.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../../../ports/device.js";
import type { DispenseExecutorOptions } from "./dispense-execution.js";

type Session = Readonly<{ definition: ValidatedTaskDefinition; epoch: number; generation: string }>;
type Context = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>;
enum PublicationFailure {
  InvalidState = "invalid_state",
  StateChanged = "state_changed",
  StorageEpochChanged = "storage_epoch_changed",
  CommunicationGenerationChanged = "communication_generation_changed",
  LifecycleNotDurable = "lifecycle_not_durable",
}

export function publicationCodes<C>(codes: Readonly<Record<keyof typeof PublicationFailure, C>>): Readonly<Record<PublicationFailure, C>> {
  return {
    [PublicationFailure.InvalidState]: codes.InvalidState,
    [PublicationFailure.StateChanged]: codes.StateChanged,
    [PublicationFailure.StorageEpochChanged]: codes.StorageEpochChanged,
    [PublicationFailure.CommunicationGenerationChanged]: codes.CommunicationGenerationChanged,
    [PublicationFailure.LifecycleNotDurable]: codes.LifecycleNotDurable,
  };
}

export abstract class TransferLifecyclePublisher<Draft extends AddLifecycleDraft | DropwiseLifecycleDraft,
  DriverSession extends Session, DriverContext extends Context> {
  readonly options: DispenseExecutorOptions;
  protected constructor(options: DispenseExecutorOptions, private readonly check: (condition: boolean, failure: PublicationFailure) => asserts condition) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }

  ready(session: DriverSession): void {
    const gate = this.options.authorization();
    this.check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, PublicationFailure.StorageEpochChanged);
    this.check(this.options.device.snapshot().communication_generation === session.generation, PublicationFailure.CommunicationGenerationChanged);
  }

  async publish(context: DriverContext, session: DriverSession, draft: Draft) {
    this.ready(session);
    const result = await this.options.store.commit(draft);
    this.check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), PublicationFailure.LifecycleNotDurable);
    this.ready(session);
    this.check(result.receipt.storage_epoch === session.epoch, PublicationFailure.StorageEpochChanged);
    const task = session.definition.current(this.options.store.readTask(context.task.entity_id));
    this.check(task !== undefined, PublicationFailure.InvalidState);
    this.check(matchesPublishedEntity(task, draft.changes[0].replacement)
      && matchesPublishedEntity(this.options.store.readDevice(context.device.entity_id), draft.changes[1]?.replacement ?? context.device), PublicationFailure.StateChanged);
    return { task, receipt: result.receipt } as const;
  }
}
