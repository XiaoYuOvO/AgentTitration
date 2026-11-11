import { ActionType } from "../../../../contracts/src/plan.js";
import { requirePump, WaterPumpError, WaterPumpErrorCode } from "../actions/pump-context-support.js";
import type { WaterPumpInput } from "../actions/water-pump-context.js";
import { WaterPumpReservation } from "./water-pump-transition.js";

export type PumpReservation = WaterPumpReservation;
abstract class PumpReservationFactory { abstract create(input: WaterPumpInput): PumpReservation; }
class WaterPumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): WaterPumpReservation { return WaterPumpReservation.create(input); }
}
class UnsupportedPumpFactory extends PumpReservationFactory {
  override create(): never { throw new WaterPumpError(WaterPumpErrorCode.InvalidState); }
}
const unsupported = new UnsupportedPumpFactory();
const factories: Readonly<Record<ActionType, PumpReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: unsupported, [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported,
  [ActionType.Clean]: unsupported, [ActionType.Water]: new WaterPumpFactory(), [ActionType.Uv]: unsupported, [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createPumpReservation(input: WaterPumpInput): PumpReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requirePump(action !== undefined); return factories[action.action].create(input);
}
