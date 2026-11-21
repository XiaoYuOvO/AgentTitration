import type { ActiveWaterProgress } from "../../../domain/active-action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { positionDependencyVersions } from "../../actions/transfer-position.js";
import { PlatformQuerySelector, ZQuerySelector, PositionQueryContext, positionQueryInput, requirePositionQueryReady } from "../primitives/position-query-support.js";
import type { PositionQueryIdentity, PositionQuerySelector } from "../primitives/position-query-support.js";
import { waterPositionProgress } from "./water-position-state.js";
import { requirePosition as check } from "../primitives/position-transition-support.js";
import type { WaterPositionInput } from "./water-position-transition.js";

type QueryStage = TransferStage.Lift | TransferStage.Move | TransferStage.Lower | TransferStage.PostLift;
const selectors: Readonly<Record<QueryStage, PositionQuerySelector>> = Object.freeze({
  [TransferStage.Lift]: new ZQuerySelector(), [TransferStage.Move]: new PlatformQuerySelector(),
  [TransferStage.Lower]: new ZQuerySelector(), [TransferStage.PostLift]: new ZQuerySelector(),
});
function queryStage(stage: TransferStage): stage is QueryStage { return Object.hasOwn(selectors, stage); }
export type WaterPositionQueryIdentity = PositionQueryIdentity;
export class WaterPositionQueryContext extends PositionQueryContext<ActiveWaterProgress> {
  private constructor(input: WaterPositionInput, actionProgress: ActiveWaterProgress, selector: PositionQuerySelector) { super(input, actionProgress, selector); }
  protected override dependencies(device: SimulationDeviceEntity) { return positionDependencyVersions(device); }
  static create(input: WaterPositionInput): WaterPositionQueryContext {
    const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
    const task = definition.current(input.task); check(task !== undefined);
    const copied = positionQueryInput({ ...input, task }), { actionProgress, transfer } = waterPositionProgress(copied.task, definition);
    requirePositionQueryReady(copied);
    check(transfer.direction === TransferDirection.Dispense && sameValue(actionProgress.dependency_versions, positionDependencyVersions(copied.device)));
    check(queryStage(transfer.stage)); return new WaterPositionQueryContext(copied, actionProgress, selectors[transfer.stage]);
  }
}
