import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { findUnique } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requireCleanContents } from "./pre-clean-context.js";
import { StandaloneCleanContext } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import { requireValve, ValveContextErrorCode } from "./valve-context-support.js";
import { CleanValveContextBase } from "./clean-valve-context-base.js";

export class StandaloneCleanDispenseValveContext extends CleanValveContextBase<StandaloneCleanContext> {
  get progress() { return this.current.progress; }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanDispenseValveContext {
    const context = StandaloneCleanContext.create(input, fixed), { progress, definition } = context;
    requireValve(progress.stage === CleanStage.DispenseValve && progress.deadline_at === null);
    const configuration = definition.snapshot.actions.standalone_clean;
    const source = findUnique(definition.snapshot.sources, value => value.source_id === definition.snapshot.bindings.syringe_clean);
    requireValve(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed, ValveContextErrorCode.PreconditionFailed);
    const sources = progress.dependency_versions.sources, captured = sources[0];
    requireValve(sources.length === 1 && captured !== undefined && captured.source_id === source.source_id && captured.batch_id === source.batch_id
      && captured.source_version === source.version && captured.inventory_id === source.source_id, ValveContextErrorCode.PreconditionFailed);
    requireCleanContents(context, source, configuration.aspirate.delta_steps);
    const valve = new StandaloneCleanDispenseValveContext(context, progress.waste_id, configuration.dispense_us,
      configuration.valve_settle_ms, sources);
    Object.freeze(valve);
    return valve;
  }
}
