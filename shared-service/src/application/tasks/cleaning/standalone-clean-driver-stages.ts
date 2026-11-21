import { WriteStatus } from "../../../../../contracts/src/journal.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import { CleanDriverCode as Code, requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverContext } from "./clean-driver-scope.js";
import { CleanPositionStageHandler, createCleanStages } from "./clean-driver-stages.js";
import type { CleanDriverServices, CleanDriverStep } from "./clean-driver-stages.js";
import { prepareStandaloneCleanCycle } from "./standalone-clean-cycle.js";

class StandaloneCleanLiftHandler extends CleanPositionStageHandler<ActionType.Clean> {
  override async run(context: CleanDriverContext<ActionType.Clean>, services: CleanDriverServices<ActionType.Clean>): Promise<CleanDriverStep> {
    if (context.clean.cycle_index + 1 === context.clean.cycle_count) return super.run(context, services);
    const { options, request } = services, inventory = options.store.readInventory(context.definition.snapshot.bindings.syringe_clean); check(inventory !== null);
    const id = options.next_id, draft = prepareStandaloneCleanCycle({ task: context.task, device: context.device, inventories: [inventory], now_ms: options.now() },
      id(), { ...request.correlation, operation_id: id() });
    const result = await options.store.commit(draft);
    check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), Code.CycleNotDurable);
    check(result.receipt.storage_epoch === services.storage_epoch, Code.StorageEpochChanged);
    return { done: false, waiting: false, ok: true, task_delta: 1, device_delta: 0, anchor: null };
  }
}
export const standaloneCleanStages = createCleanStages(new StandaloneCleanLiftHandler());
