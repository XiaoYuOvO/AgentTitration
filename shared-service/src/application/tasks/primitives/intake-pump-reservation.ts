import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { AddIntakePumpReservation } from "../transfer/add-intake-pump-transition.js";
import { DropwisePostCleanIntakePumpReservation } from "../cleaning/dropwise-post-clean-intake-pump-transition.js";
import { DropwiseIntakePumpReservation } from "../transfer/dropwise-intake-pump-transition.js";
import { TitrationIntakePumpReservation } from "../titration/titration-intake-pump-transition.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionContext } from "../../actions/action-command.js";
import { PumpContextError, PumpContextErrorCode, requirePump } from "../../actions/water-pump-context.js";
import { CleanIntakePumpReservation } from "../cleaning/clean-intake-pump-transition.js";
import { WaterIntakePumpReservation } from "../transfer/water-intake-pump-transition.js";
import { StandaloneCleanIntakePumpReservation } from "../cleaning/standalone-clean-intake-pump-transition.js";

export type IntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
export type IntakePumpReservation = TitrationIntakePumpReservation | DropwisePostCleanIntakePumpReservation | DropwiseIntakePumpReservation | WaterIntakePumpReservation | CleanIntakePumpReservation | AddIntakePumpReservation | StandaloneCleanIntakePumpReservation;
abstract class IntakePumpFactory { abstract create(input: IntakePumpInput): IntakePumpReservation; }
class StandaloneCleanIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): StandaloneCleanIntakePumpReservation { return StandaloneCleanIntakePumpReservation.create(input); }
}
class WaterIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): WaterIntakePumpReservation { return WaterIntakePumpReservation.create(input); }
}
class PreCleanIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.create(input); }
}
class PostCleanIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): CleanIntakePumpReservation { return CleanIntakePumpReservation.createPost(input); }
}
class UnsupportedIntakePumpFactory extends IntakePumpFactory {
  override create(): never { throw new PumpContextError(PumpContextErrorCode.InvalidState); }
}
class AddSourceIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): AddIntakePumpReservation { return AddIntakePumpReservation.create(input); }
}
class AddIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): IntakePumpReservation {
    const progress = input.task.value.progress;
    requirePump(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage));
    return addFactories[progress.stage].create(input);
  }
}
class DropwiseSourceIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): DropwiseIntakePumpReservation { return DropwiseIntakePumpReservation.create(input); }
}
class DropwisePostCleanIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): DropwisePostCleanIntakePumpReservation { return DropwisePostCleanIntakePumpReservation.create(input); }
}
class DropwiseIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): IntakePumpReservation {
    const progress = input.task.value.progress;
    requirePump(progress?.action === ActionType.Dropwise && !progress.completed && isDropwiseStage(progress.stage));
    return dropwiseFactories[progress.stage].create(input);
  }
}
class TitrationSourceIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): TitrationIntakePumpReservation { return TitrationIntakePumpReservation.create(input); }
}
class TitrationIntakePumpFactory extends IntakePumpFactory {
  override create(input: IntakePumpInput): IntakePumpReservation {
    const progress = input.task.value.progress;
    requirePump(progress?.action === ActionType.Titrate && !progress.completed && isTitrationStage(progress.stage));
    return titrationFactories[progress.stage].create(input);
  }
}
const unsupported = new UnsupportedIntakePumpFactory();
const titrationFactories: Readonly<Record<TitrationStage, IntakePumpFactory>> = Object.freeze({
  [TitrationStage.Inspect]: unsupported, [TitrationStage.Source]: unsupported, [TitrationStage.Aspirate]: new TitrationSourceIntakePumpFactory(),
  [TitrationStage.Target]: unsupported, [TitrationStage.Vision]: unsupported, [TitrationStage.Refill]: new TitrationSourceIntakePumpFactory(),
  [TitrationStage.FinalReview]: unsupported, [TitrationStage.Residue]: unsupported, [TitrationStage.PostClean]: unsupported, [TitrationStage.Done]: unsupported,
});
function isTitrationStage(stage: string): stage is TitrationStage { return Object.hasOwn(titrationFactories, stage); }
const dropwiseFactories: Readonly<Record<DropwiseStage, IntakePumpFactory>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: unsupported, [DropwiseStage.Aspirate]: new DropwiseSourceIntakePumpFactory(),
  [DropwiseStage.Target]: unsupported, [DropwiseStage.Dispense]: unsupported, [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: new DropwisePostCleanIntakePumpFactory(), [DropwiseStage.Done]: unsupported,
});
function isDropwiseStage(stage: string): stage is DropwiseStage { return Object.hasOwn(dropwiseFactories, stage); }
const addFactories: Readonly<Record<AddStage, IntakePumpFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: new PreCleanIntakePumpFactory(), [AddStage.Source]: unsupported,
  [AddStage.Aspirate]: new AddSourceIntakePumpFactory(), [AddStage.Target]: unsupported, [AddStage.Dispense]: unsupported, [AddStage.PostClean]: new PostCleanIntakePumpFactory(), [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(addFactories, stage); }
const factories: Readonly<Record<ActionType, IntakePumpFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddIntakePumpFactory(),
  [ActionType.Dropwise]: new DropwiseIntakePumpFactory(), [ActionType.Titrate]: new TitrationIntakePumpFactory(), [ActionType.Clean]: new StandaloneCleanIntakePumpFactory(),
  [ActionType.Water]: new WaterIntakePumpFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createIntakePumpReservation(input: IntakePumpInput): IntakePumpReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requirePump(action !== undefined);
  return factories[action.action].create(input);
}
