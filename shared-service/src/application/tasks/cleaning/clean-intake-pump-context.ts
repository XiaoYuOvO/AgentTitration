import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { AddPreCleanContext } from "../../actions/pre-clean-context.js";
import { AddPostCleanContext } from "../../actions/post-clean-position.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { prepareCleanIntake } from "./clean-intake-preparation.js";
import type { CleanIntakePrepared } from "./clean-intake-preparation.js";

export { cleanIntakeVolume } from "./clean-intake-preparation.js";
export type CleanIntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
type CleanContext = AddPreCleanContext | AddPostCleanContext;
type Configuration = ValidatedTaskDefinition["snapshot"]["actions"]["post_clean"];
export class CleanIntakePumpContext {
  private constructor(readonly before: CleanContext, readonly configuration: Configuration,
    readonly path: CleanIntakePrepared["path"], readonly source: ValidatedTaskDefinition["snapshot"]["sources"][number], readonly inventory: CleanIntakePrepared["inventory"],
    readonly command: CleanIntakePrepared["command"], readonly amount: CleanIntakePrepared["amount"],
    readonly reserved_total: CleanIntakePrepared["reserved_total"], readonly remaining_after: CleanIntakePrepared["remaining_after"]) { Object.freeze(this); }
  static create(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpContext {
    const context = AddPreCleanContext.create(input, fixed);
    const pump = CleanIntakePumpContext.capture(input, context, context.definition.snapshot.actions.pre_clean, context.clean.cycle_index === 0 ? [] : context.progress.dependency_versions.sources);
    if (context.clean.cycle_index > 0) check(sameValue(context.progress.dependency_versions, pump.dependencies()), Code.PreconditionFailed);
    return pump;
  }
  static createPost(input: CleanIntakePumpInput, fixed?: ValidatedTaskDefinition): CleanIntakePumpContext {
    const context = AddPostCleanContext.createIntake(input, fixed);
    const pump = CleanIntakePumpContext.capture(input, context, context.definition.snapshot.actions.post_clean, context.progress.dependency_versions.sources);
    if (context.clean.cycle_index > 0) check(sameValue(context.progress.dependency_versions, pump.dependencies()), Code.PreconditionFailed);
    return pump;
  }
  private static capture(input: CleanIntakePumpInput, context: CleanContext, configuration: Configuration, sources: CleanContext["progress"]["dependency_versions"]["sources"]): CleanIntakePumpContext {
    const { device, definition, progress, clean } = context;
    check(clean.stage === CleanStage.Aspirate && clean.deadline_at === null);
    const prepared = prepareCleanIntake({ device, definition, waste_id: clean.waste_id, dependency_versions: progress.dependency_versions,
      inventories: input.inventories }, configuration, sources);
    return new CleanIntakePumpContext(context, configuration, prepared.path, prepared.source, prepared.inventory,
      prepared.command, prepared.amount, prepared.reserved_total, prepared.remaining_after);
  }
  dependencies(device: SimulationDeviceEntity = this.before.device, inventory: SimulationInventoryEntity = this.inventory) {
    return intakeDependencyVersions(device, [{ source_id: this.source.source_id, batch_id: this.source.batch_id, source_version: this.source.version,
      inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  }
}
