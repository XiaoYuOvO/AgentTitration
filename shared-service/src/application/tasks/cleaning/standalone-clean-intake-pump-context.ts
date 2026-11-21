import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanContext } from "../../actions/standalone-clean-context.js";
import { requirePump as check } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { prepareCleanIntake } from "./clean-intake-preparation.js";
import type { CleanIntakePrepared } from "./clean-intake-preparation.js";
import type { IntakePumpInput } from "../primitives/intake-pump-execution-policy.js";

export class StandaloneCleanIntakePumpContext {
  private constructor(readonly before: StandaloneCleanContext, readonly prepared: CleanIntakePrepared) { Object.freeze(this); }
  get configuration() { return this.before.definition.snapshot.actions.standalone_clean; }
  static create(input: IntakePumpInput, fixed?: ValidatedTaskDefinition): StandaloneCleanIntakePumpContext {
    const before = StandaloneCleanContext.create(input, fixed), { progress, definition, device } = before;
    check(progress.stage === CleanStage.Aspirate && progress.deadline_at === null);
    const context = new StandaloneCleanIntakePumpContext(before, prepareCleanIntake({ definition, device, waste_id: progress.waste_id,
      dependency_versions: progress.dependency_versions, inventories: input.inventories }, definition.snapshot.actions.standalone_clean,
    progress.cycle_index === 0 ? [] : progress.dependency_versions.sources));
    if (progress.cycle_index > 0) check(sameValue(progress.dependency_versions, context.dependencies()));
    return context;
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.prepared.inventory) {
    const { source } = this.prepared;
    return intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
