import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import { AddCleanPositionContext } from "../../actions/clean-position.js";
import { PostCleanPositionContext } from "../../actions/post-clean-position.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { PlatformQuerySelector, ZQuerySelector, PositionQueryContext, positionQueryInput, requirePositionQueryReady } from "../primitives/position-query-support.js";
import type { PositionQuerySelector } from "../primitives/position-query-support.js";
import { requirePosition, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type QueryStage = CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
const selectors: Readonly<Record<QueryStage, PositionQuerySelector>> = Object.freeze({
  [CleanStage.Lift]: new ZQuerySelector(), [CleanStage.Waste]: new PlatformQuerySelector(), [CleanStage.Lower]: new ZQuerySelector(),
});
function queryStage(stage: CleanStage): stage is QueryStage { return Object.hasOwn(selectors, stage); }
export class CleanPositionQueryContext extends PositionQueryContext<ActiveAddProgress> {
  private constructor(input: PositionTransitionInput, actionProgress: ActiveAddProgress, selector: PositionQuerySelector) { super(input, actionProgress, selector); }
  protected override dependencies(device: SimulationDeviceEntity) { return intakeDependencyVersions(device, this.actionProgress.dependency_versions.sources); }
  static create(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.capture(input, AddCleanPositionContext.create(input)); }
  static createPost(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.capture(input, PostCleanPositionContext.create(input)); }
  private static capture(input: PositionTransitionInput, context: AddCleanPositionContext): CleanPositionQueryContext {
    const copied = positionQueryInput({ ...input, task: context.task, device: context.device });
    requirePositionQueryReady(copied);
    const contents = copied.device.value.liquid_path.syringe_contents;
    requirePosition(contents.knowledge === StateCertainty.Known && BigInt(contents.value.volume_nl.numerator) === 0n
      && sameValue(context.progress.dependency_versions, context.dependencies()), WaterPositionErrorCode.PreconditionFailed);
    requirePosition(queryStage(context.stage)); return new CleanPositionQueryContext(copied, context.progress, selectors[context.stage]);
  }
}
