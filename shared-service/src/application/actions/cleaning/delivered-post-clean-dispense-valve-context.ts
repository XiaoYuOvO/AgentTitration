import { residuePassSteps } from "../../../../../contracts/src/action-subprogress.js";
import { findUnique } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DeliveredPostCleanContext } from "./delivered-post-clean-context.js";
import { requireCleanContents } from "./pre-clean-context.js";
import { requireValve as check } from "../transfer/index.js";
import { CleanValveContextBase } from "./clean-valve-context-base.js";

export class DeliveredPostCleanDispenseValveContext extends CleanValveContextBase<DeliveredPostCleanContext> {
  get actionProgress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanDispenseValveContext {
    const context = DeliveredPostCleanContext.createDispenseValve(input, fixed), { progress: actionProgress, definition, clean } = context;
    const configuration = definition.snapshot.actions.post_clean;
    const steps = residuePassSteps(clean);
    const id = steps ? context.device.value.liquid_path.syringe_contents.value?.source_id : definition.snapshot.bindings.syringe_clean;
    const source = findUnique(definition.snapshot.sources, value => value.source_id === id);
    check(source !== undefined); requireCleanContents(context, source, steps ?? configuration.aspirate.delta_steps);
    const valve = new DeliveredPostCleanDispenseValveContext(context, clean.waste_id, configuration.dispense_us,
      configuration.valve_settle_ms, actionProgress.dependency_versions.sources);
    Object.freeze(valve);
    return valve;
  }
}
