import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TitrationTargetPositionContext } from "../../actions/titration-target-position.js";
import type { TitrationTargetParent } from "../../actions/titration-target-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";
import { PlatformQuerySelector, ZQuerySelector, PositionQueryContext, positionQueryInput, requirePositionQueryReady } from "../primitives/position-query-support.js";
import type { PositionQuerySelector } from "../primitives/position-query-support.js";
import { requirePosition, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Stage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower;
const selectors: Readonly<Record<Stage, PositionQuerySelector>> = Object.freeze({
  [TransferStage.Lift]: new ZQuerySelector(), [TransferStage.Move]: new PlatformQuerySelector(), [TransferStage.Lower]: new ZQuerySelector(),
});
function queryStage(stage: TransferStage): stage is Stage { return Object.hasOwn(selectors, stage); }
export class TitrationTargetPositionQueryContext extends PositionQueryContext<TitrationTargetParent> {
  private constructor(input: PositionTransitionInput, parent: TitrationTargetParent, selector: PositionQuerySelector) { super(input, parent, selector); }
  protected override dependencies(device: SimulationDeviceEntity) { return intakeDependencyVersions(device, this.parent.dependency_versions.sources); }
  static create(input: PositionTransitionInput): TitrationTargetPositionQueryContext {
    const context = TitrationTargetPositionContext.create(input), copied = positionQueryInput({ ...input, task: context.task, device: context.device });
    requirePositionQueryReady(copied); requirePosition(context.preconditionFailure() === null, WaterPositionErrorCode.PreconditionFailed);
    requirePosition(queryStage(context.transfer.stage)); return new TitrationTargetPositionQueryContext(copied, context.progress, selectors[context.transfer.stage]);
  }
}
