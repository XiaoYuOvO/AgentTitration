import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { sameValue } from "../../../domain/collections.js";
import { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { prepareCleanIntake } from "./clean-intake-preparation.js";
import type { CleanIntakePrepared } from "./clean-intake-preparation.js";
import type { CleanIntakePumpInput } from "./clean-intake-pump-context.js";

export class DeliveredPostCleanIntakePumpContext {
  private constructor(readonly before: DeliveredPostCleanContext, private readonly prepared: CleanIntakePrepared) { Object.freeze(this); }
  get configuration() { return this.before.definition.snapshot.actions.post_clean; }
  get path() { return this.prepared.path; }
  get source() { return this.prepared.source; }
  get inventory() { return this.prepared.inventory; }
  get command() { return this.prepared.command; }
  get amount() { return this.prepared.amount; }
  get reserved_total() { return this.prepared.reserved_total; }
  get remaining_after() { return this.prepared.remaining_after; }
  static create(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanIntakePumpContext {
    const before = DeliveredPostCleanContext.createIntake(input, fixed), { definition, device, clean, progress } = before;
    check(clean.stage === CleanStage.Aspirate);
    const prepared = prepareCleanIntake({ definition, device, waste_id: clean.waste_id, dependency_versions: progress.dependency_versions,
      inventories: input.inventories }, definition.snapshot.actions.post_clean, progress.dependency_versions.sources);
    const context = new DeliveredPostCleanIntakePumpContext(before, prepared);
    if (clean.cycle_index > 0) check(sameValue(progress.dependency_versions, context.dependencies()), Code.PreconditionFailed);
    return context;
  }
  dependencies(device = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    return intakeDependencyVersions(device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
