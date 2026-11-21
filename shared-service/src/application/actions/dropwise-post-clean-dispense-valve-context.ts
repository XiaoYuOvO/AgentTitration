import { findUnique } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DropwisePostCleanContext } from "./dropwise-post-clean-context.js";
import { requireCleanContents } from "./pre-clean-context.js";
import { requireValve as check } from "./valve-context-support.js";
import { CleanValveContextBase } from "./clean-valve-context-base.js";

export class DropwisePostCleanDispenseValveContext extends CleanValveContextBase<DropwisePostCleanContext> {
  get actionProgress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanDispenseValveContext {
    const context = DropwisePostCleanContext.createDispenseValve(input, fixed), { progress: actionProgress, definition, clean } = context;
    const configuration = definition.snapshot.actions.post_clean;
    const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
    check(source !== undefined); requireCleanContents(context, source, configuration.aspirate.delta_steps);
    const valve = new DropwisePostCleanDispenseValveContext(context, clean.waste_id, configuration.dispense_us,
      configuration.valve_settle_ms, actionProgress.dependency_versions.sources);
    Object.freeze(valve);
    return valve;
  }
}
