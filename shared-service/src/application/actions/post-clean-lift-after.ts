import { requirePreClean } from "./pre-clean-context.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { AddCleanPositionContext } from "./clean-position.js";
import type { CleanPositionInput } from "./clean-position.js";
import { AddPostCleanContext } from "./post-clean-position.js";
import { parallelPumpDependencyVersions } from "./water-transfer-dependencies.js";

export class PostCleanLiftAfterContext extends AddCleanPositionContext {
  static override create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): PostCleanLiftAfterContext {
    return this.fromParent(AddPostCleanContext.createLiftAfter(input, fixed));
  }
  static override fromParent(context: AddPostCleanContext): PostCleanLiftAfterContext {
    requirePreClean(context.clean.stage === CleanStage.LiftAfter && context.clean.cycle_index + 1 === context.clean.cycle_count);
    return new PostCleanLiftAfterContext(context.definition, context.task, context.device, context.progress, context.clean, CleanStage.LiftAfter);
  }
  override get canLiftAfter(): boolean { return this.clean.cycle_index + 1 === this.clean.cycle_count; }
  override dependencies(device: SimulationDeviceEntity = this.device) { return parallelPumpDependencyVersions(device, this.progress.dependency_versions.sources); }
}
