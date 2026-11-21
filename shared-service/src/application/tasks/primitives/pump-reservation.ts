import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { DropwiseDispensePumpReservation } from "../transfer/dropwise-dispense-pump-transition.js";
import { AddDispensePumpReservation } from "../transfer/add-dispense-pump-transition.js";
import { requirePump, PumpContextError, PumpContextErrorCode } from "../../actions/pump-context-support.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { WaterPumpReservation } from "../transfer/water-pump-transition.js";

export type PumpReservation = WaterPumpReservation | AddDispensePumpReservation | DropwiseDispensePumpReservation;
abstract class PumpReservationFactory { abstract create(input: WaterPumpInput): PumpReservation; }
class WaterPumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): WaterPumpReservation { return WaterPumpReservation.create(input); }
}
class UnsupportedPumpFactory extends PumpReservationFactory {
  override create(): never { throw new PumpContextError(PumpContextErrorCode.InvalidState); }
}
const unsupported = new UnsupportedPumpFactory();
class AddDispensePumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): AddDispensePumpReservation { return AddDispensePumpReservation.create(input); }
}
class AddPumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): PumpReservation {
    const progress = input.task.value.progress; requirePump(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage));
    return addFactories[progress.stage].create(input);
  }
}
class DropwiseDispensePumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): DropwiseDispensePumpReservation { return DropwiseDispensePumpReservation.create(input); }
}
class DropwisePumpFactory extends PumpReservationFactory {
  override create(input: WaterPumpInput): PumpReservation {
    const progress = input.task.value.progress; requirePump(progress?.action === ActionType.Dropwise && !progress.completed && isDropwiseStage(progress.stage));
    return dropwiseFactories[progress.stage].create(input);
  }
}
const dropwiseFactories: Readonly<Record<DropwiseStage, PumpReservationFactory>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: unsupported, [DropwiseStage.Aspirate]: unsupported, [DropwiseStage.Target]: unsupported,
  [DropwiseStage.Dispense]: new DropwiseDispensePumpFactory(), [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: unsupported, [DropwiseStage.Done]: unsupported,
});
function isDropwiseStage(stage: string): stage is DropwiseStage { return Object.hasOwn(dropwiseFactories, stage); }
const addFactories: Readonly<Record<AddStage, PumpReservationFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: unsupported, [AddStage.Source]: unsupported, [AddStage.Aspirate]: unsupported,
  [AddStage.Target]: unsupported, [AddStage.Dispense]: new AddDispensePumpFactory(), [AddStage.PostClean]: unsupported, [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(addFactories, stage); }
const factories: Readonly<Record<ActionType, PumpReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddPumpFactory(), [ActionType.Dropwise]: new DropwisePumpFactory(), [ActionType.Titrate]: unsupported,
  [ActionType.Clean]: unsupported, [ActionType.Water]: new WaterPumpFactory(), [ActionType.Uv]: unsupported, [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createPumpReservation(input: WaterPumpInput): PumpReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requirePump(action !== undefined); return factories[action.action].create(input);
}
