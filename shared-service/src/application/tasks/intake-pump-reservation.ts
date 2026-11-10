import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionContext } from "../actions/action-command.js";
import { WaterPumpError, WaterPumpErrorCode, requirePump } from "../actions/water-pump-context.js";
import { CleanIntakePumpReservation } from "./clean-intake-pump-transition.js";
import { WaterIntakePumpReservation } from "./water-intake-pump-transition.js";

export type IntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
export type IntakePumpReservation = WaterIntakePumpReservation | CleanIntakePumpReservation;
abstract class IntakePumpFactory { abstract create(input: IntakePumpInput): IntakePumpReservation; }
class WaterIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): WaterIntakePumpReservation { return WaterIntakePumpReservation.create(input); }
}
class PreCleanIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.create(input); }
}
class UnsupportedIntakePumpFactory extends IntakePumpFactory {
  override create(): never { throw new WaterPumpError(WaterPumpErrorCode.InvalidState); }
}
const unsupported = new UnsupportedIntakePumpFactory();
const factories: Readonly<Record<ActionType, IntakePumpFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new PreCleanIntakePumpFactory(),
  [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported, [ActionType.Clean]: unsupported,
  [ActionType.Water]: new WaterIntakePumpFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createIntakePumpReservation(input: IntakePumpInput): IntakePumpReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requirePump(action !== undefined);
  return factories[action.action].create(input);
}
