import { ActionType } from "../../../../contracts/src/plan.js";
import { WaterValveError, WaterValveErrorCode, requireValve } from "../actions/valve-context-support.js";
import { CleanValveReservation } from "./clean-valve-transition.js";
import { WaterValveReservation } from "./water-valve-transition.js";
import type { ValveInput } from "./valve-transition-support.js";

export type ValveReservation = WaterValveReservation | CleanValveReservation;
abstract class ValveReservationFactory { abstract create(input: ValveInput): ValveReservation; }
class WaterValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): WaterValveReservation { return WaterValveReservation.create(input); }
}
class PreCleanValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): CleanValveReservation { return CleanValveReservation.create(input); }
}
class UnsupportedValveFactory extends ValveReservationFactory {
  override create(): never { throw new WaterValveError(WaterValveErrorCode.InvalidState); }
}
const unsupported = new UnsupportedValveFactory();
const factories: Readonly<Record<ActionType, ValveReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new PreCleanValveFactory(),
  [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported, [ActionType.Clean]: unsupported,
  [ActionType.Water]: new WaterValveFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createValveReservation(input: ValveInput): ValveReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requireValve(action !== undefined);
  return factories[action.action].create(input);
}
