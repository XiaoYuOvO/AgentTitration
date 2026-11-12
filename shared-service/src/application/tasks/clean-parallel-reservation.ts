import { AddStage } from "../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { WaterPumpError, WaterPumpErrorCode, requirePump } from "../actions/water-pump-context.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";
import { StandaloneCleanParallelReservation } from "./standalone-clean-parallel-transition.js";
import type { CleanParallelInput } from "./clean-parallel-support.js";

export type CleanParallelReservationLike = CleanParallelReservation | StandaloneCleanParallelReservation;
abstract class CleanParallelFactory { abstract create(input: CleanParallelInput): CleanParallelReservationLike; }
class PreCleanParallelFactory extends CleanParallelFactory {
  override create(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.create(input); }
}
class PostCleanParallelFactory extends CleanParallelFactory {
  override create(input: CleanParallelInput): CleanParallelReservation { return CleanParallelReservation.createPost(input); }
}
class UnsupportedParallelFactory extends CleanParallelFactory { override create(): never { throw new WaterPumpError(WaterPumpErrorCode.InvalidState); } }
const unsupported = new UnsupportedParallelFactory();
const factories: Readonly<Record<AddStage, CleanParallelFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: new PreCleanParallelFactory(), [AddStage.Source]: unsupported, [AddStage.Aspirate]: unsupported,
  [AddStage.Target]: unsupported, [AddStage.Dispense]: unsupported, [AddStage.PostClean]: new PostCleanParallelFactory(), [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(factories, stage); }
class AddCleanParallelFactory extends CleanParallelFactory {
  override create(input: CleanParallelInput): CleanParallelReservationLike {
    const progress = input.task.value.progress; requirePump(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage));
    return factories[progress.stage].create(input);
  }
}
class StandaloneCleanParallelFactory extends CleanParallelFactory {
  override create(input: CleanParallelInput): StandaloneCleanParallelReservation { return StandaloneCleanParallelReservation.create(input); }
}
const actions: Readonly<Record<ActionType, CleanParallelFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddCleanParallelFactory(), [ActionType.Dropwise]: unsupported,
  [ActionType.Titrate]: unsupported, [ActionType.Clean]: new StandaloneCleanParallelFactory(), [ActionType.Water]: unsupported,
  [ActionType.Uv]: unsupported, [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createCleanParallelReservation(input: CleanParallelInput): CleanParallelReservationLike {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requirePump(action !== undefined);
  return actions[action.action].create(input);
}
