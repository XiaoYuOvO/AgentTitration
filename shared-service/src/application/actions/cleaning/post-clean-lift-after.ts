import { requirePreClean } from "./pre-clean-context.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { AddCleanPositionContext, type CleanPositionInput } from "./clean-position.js";
import { AddPostCleanContext } from "./post-clean-position.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../transfer/index.js";

export class PostCleanPostLiftContext extends AddCleanPositionContext {
  static override create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): PostCleanPostLiftContext {
    return this.fromParent(AddPostCleanContext.createPostLift(input, fixed));
  }
  static override fromParent(context: AddPostCleanContext): PostCleanPostLiftContext {
    requirePreClean(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 === context.clean.cycle_count);
    return new PostCleanPostLiftContext(context.definition, context.task, context.device, context.progress, context.clean, CleanStage.PostLift);
  }
  override get canPostLift(): boolean { return this.clean.cycle_index + 1 === this.clean.cycle_count; }
  override dependencies(device: SimulationDeviceEntity = this.device) { return (this.definition.attachedSyringeOnly ? intakeDependencyVersions : parallelPumpDependencyVersions)(device, this.progress.dependency_versions.sources); }
}
