import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { StandaloneCleanContext } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import { requireValve, ValveContextErrorCode } from "./valve-context-support.js";
import { CleanValveContextBase } from "./clean-valve-context-base.js";

export class StandaloneCleanIntakeValveContext extends CleanValveContextBase<StandaloneCleanContext> {
  get progress() { return this.current.progress; }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanIntakeValveContext {
    const context = StandaloneCleanContext.create(input, fixed), { progress, device, definition } = context;
    requireValve(progress.stage === CleanStage.IntakeValve && progress.deadline_at === null);
    const contents = device.value.liquid_path.syringe_contents;
    requireValve(contents.knowledge === StateCertainty.Known && BigInt(contents.value.volume_nl.numerator) === 0n, ValveContextErrorCode.PreconditionFailed);
    const configuration = definition.snapshot.actions.standalone_clean;
    const valve = new StandaloneCleanIntakeValveContext(context, progress.waste_id, configuration.intake_us,
      configuration.valve_settle_ms, progress.cycle_index === 0 ? [] : progress.dependency_versions.sources);
    Object.freeze(valve);
    return valve;
  }
}
