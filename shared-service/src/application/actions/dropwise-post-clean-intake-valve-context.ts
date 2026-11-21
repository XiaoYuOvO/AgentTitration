import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DropwisePostCleanContext } from "./dropwise-post-clean-context.js";
import { requireValve as check, ValveContextErrorCode as Code } from "./valve-context-support.js";
import { CleanValveContextBase } from "./clean-valve-context-base.js";

export class DropwisePostCleanIntakeValveContext extends CleanValveContextBase<DropwisePostCleanContext> {
  get actionProgress() { return this.current.progress; }
  get clean() { return this.current.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanIntakeValveContext {
    const context = DropwisePostCleanContext.createIntake(input, fixed), { device, progress: actionProgress, definition, clean } = context;
    check(clean.stage === CleanStage.IntakeValve);
    const contents = device.value.liquid_path.syringe_contents;
    check(contents.knowledge === StateCertainty.Known && BigInt(contents.value.volume_nl.numerator) === 0n, Code.PreconditionFailed);
    const configuration = definition.snapshot.actions.post_clean;
    const valve = new DropwisePostCleanIntakeValveContext(context, clean.waste_id, configuration.intake_us,
      configuration.valve_settle_ms, actionProgress.dependency_versions.sources);
    Object.freeze(valve);
    return valve;
  }
}
