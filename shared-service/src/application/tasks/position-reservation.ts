import { ActionType } from "../../../../contracts/src/plan.js";
import { CleanPositionReservation } from "./clean-position-transition.js";
import { requirePosition, WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionTransitionInput } from "./position-transition-support.js";
import { WaterPositionReservation } from "./water-position-transition.js";

export type PositionReservation = WaterPositionReservation | CleanPositionReservation;
abstract class PositionReservationFactory { abstract create(input: PositionTransitionInput): PositionReservation; }
class WaterPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): WaterPositionReservation { return WaterPositionReservation.create(input); }
}
class PreCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.create(input); }
}
class UnsupportedPositionFactory extends PositionReservationFactory {
  override create(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
const unsupported = new UnsupportedPositionFactory();
const factories: Readonly<Record<ActionType, PositionReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new PreCleanPositionFactory(),
  [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported, [ActionType.Clean]: unsupported,
  [ActionType.Water]: new WaterPositionFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createPositionReservation(input: PositionTransitionInput): PositionReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index];
  requirePosition(action !== undefined); return factories[action.action].create(input);
}
