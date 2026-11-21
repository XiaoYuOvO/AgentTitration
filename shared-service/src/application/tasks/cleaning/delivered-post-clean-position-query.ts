import type { DeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { DeliveredPostCleanPositionContext } from "../../actions/delivered-post-clean-position.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { PlatformQuerySelector, ZQuerySelector, PositionQueryContext, positionQueryInput, requirePositionQueryReady } from "../primitives/position-query-support.js";
import type { PositionQuerySelector } from "../primitives/position-query-support.js";
import { requirePosition, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Stage = CleanStage.Lift | CleanStage.Waste | CleanStage.Lower;
const selectors: Readonly<Record<Stage, PositionQuerySelector>> = Object.freeze({
  [CleanStage.Lift]: new ZQuerySelector(), [CleanStage.Waste]: new PlatformQuerySelector(), [CleanStage.Lower]: new ZQuerySelector(),
});
function queryStage(stage: CleanStage): stage is Stage { return Object.hasOwn(selectors, stage); }
export class DeliveredPostCleanPositionQueryContext extends PositionQueryContext<DeliveredCleanProgress> {
  private constructor(input: PositionTransitionInput, actionProgress: DeliveredCleanProgress, selector: PositionQuerySelector) { super(input, actionProgress, selector); }
  protected override dependencies(device: SimulationDeviceEntity) { return intakeDependencyVersions(device, this.actionProgress.dependency_versions.sources); }
  static create(input: PositionTransitionInput): DeliveredPostCleanPositionQueryContext {
    const context = DeliveredPostCleanPositionContext.create(input), copied = positionQueryInput({ ...input, task: context.task, device: context.device });
    requirePositionQueryReady(copied); requirePosition(context.preconditionFailure() === null, WaterPositionErrorCode.PreconditionFailed);
    requirePosition(queryStage(context.stage)); return new DeliveredPostCleanPositionQueryContext(copied, context.progress, selectors[context.stage]);
  }
}
