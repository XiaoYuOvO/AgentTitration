import { ActionType } from "../../../../contracts/src/plan.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../contracts/src/simulation-commit.js";
import { prepareCleanPositionAdvance } from "./clean-position-advance.js";
import { prepareWaterPositionAdvance } from "./water-position-advance.js";
import { CleanPositionReservation } from "./clean-position-transition.js";
import { requirePosition, WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionTransitionInput } from "./position-transition-support.js";
import { WaterPositionReservation } from "./water-position-transition.js";

export type PositionReservation = WaterPositionReservation | CleanPositionReservation;
abstract class PositionReservationFactory {
  abstract create(input: PositionTransitionInput): PositionReservation;
  abstract advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft;
}
class WaterPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): WaterPositionReservation { return WaterPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareWaterPositionAdvance(input, commit_id, correlation); }
}
class PreCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareCleanPositionAdvance(input, commit_id, correlation); }
}
class UnsupportedPositionFactory extends PositionReservationFactory {
  override create(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override advance(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
const unsupported = new UnsupportedPositionFactory();
const factories: Readonly<Record<ActionType, PositionReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new PreCleanPositionFactory(),
  [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported, [ActionType.Clean]: unsupported,
  [ActionType.Water]: new WaterPositionFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
function positionFactory(input: PositionTransitionInput): PositionReservationFactory {
  const action = input.task.value.plan.move_list[input.task.value.action_index];
  requirePosition(action !== undefined); return factories[action.action];
}
export function createPositionReservation(input: PositionTransitionInput): PositionReservation { return positionFactory(input).create(input); }
export function preparePositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return positionFactory(input).advance(input, commit_id, correlation);
}
