import { ActionType } from "../../../../contracts/src/plan.js";
import { AddStage } from "../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { AddIntakeValveReservation } from "./add-intake-valve-transition.js";
import { AddDispenseValveReservation } from "./add-dispense-valve-transition.js";
import { WaterValveError, WaterValveErrorCode, requireValve } from "../actions/valve-context-support.js";
import { CleanValveReservation } from "./clean-valve-transition.js";
import { WaterValveReservation } from "./water-valve-transition.js";
import { StandaloneCleanIntakeValveReservation } from "./standalone-clean-intake-valve-transition.js";
import { StandaloneCleanDispenseValveReservation } from "./standalone-clean-dispense-valve-transition.js";
import type { ValveInput } from "./valve-transition-support.js";

export type ValveReservation = WaterValveReservation | CleanValveReservation | AddIntakeValveReservation | AddDispenseValveReservation | StandaloneCleanIntakeValveReservation | StandaloneCleanDispenseValveReservation;
abstract class ValveReservationFactory { abstract create(input: ValveInput): ValveReservation; }
class WaterValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): WaterValveReservation { return WaterValveReservation.create(input); }
}
class StandaloneCleanIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): StandaloneCleanIntakeValveReservation { return StandaloneCleanIntakeValveReservation.create(input); }
}
class StandaloneCleanDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): StandaloneCleanDispenseValveReservation { return StandaloneCleanDispenseValveReservation.create(input); }
}
class StandaloneCleanValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress; requireValve(progress?.action === ActionType.Clean && !progress.completed);
    return standaloneCleanFactories[progress.stage].create(input);
  }
}
class PreCleanValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): CleanValveReservation { return CleanValveReservation.create(input); }
}
class PostCleanIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): CleanValveReservation { return CleanValveReservation.createPost(input); }
}
class PostCleanDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): CleanValveReservation { return CleanValveReservation.createPostDispense(input); }
}
class PostCleanValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Add && !progress.completed && progress.stage === AddStage.PostClean && progress.clean_progress !== null);
    return postCleanFactories[progress.clean_progress.stage].create(input);
  }
}
class UnsupportedValveFactory extends ValveReservationFactory {
  override create(): never { throw new WaterValveError(WaterValveErrorCode.InvalidState); }
}
class AddIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): AddIntakeValveReservation { return AddIntakeValveReservation.create(input); }
}
class AddDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): AddDispenseValveReservation { return AddDispenseValveReservation.create(input); }
}
class AddValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage));
    return addFactories[progress.stage].create(input);
  }
}
const unsupported = new UnsupportedValveFactory();
const standaloneCleanFactories: Readonly<Record<CleanStage, ValveReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: unsupported, [CleanStage.Lift]: unsupported, [CleanStage.Waste]: unsupported, [CleanStage.Lower]: unsupported,
  [CleanStage.IntakeValve]: new StandaloneCleanIntakeValveFactory(), [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported,
  [CleanStage.DispenseValve]: new StandaloneCleanDispenseValveFactory(), [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: unsupported, [CleanStage.Done]: unsupported,
});
const postCleanFactories: Readonly<Record<CleanStage, ValveReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: unsupported, [CleanStage.Lift]: unsupported, [CleanStage.Waste]: unsupported, [CleanStage.Lower]: unsupported,
  [CleanStage.IntakeValve]: new PostCleanIntakeValveFactory(), [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported,
  [CleanStage.DispenseValve]: new PostCleanDispenseValveFactory(), [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: unsupported, [CleanStage.Done]: unsupported,
});
const addFactories: Readonly<Record<AddStage, ValveReservationFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: new PreCleanValveFactory(), [AddStage.Source]: new AddIntakeValveFactory(),
  [AddStage.Aspirate]: unsupported, [AddStage.Target]: new AddDispenseValveFactory(), [AddStage.Dispense]: unsupported, [AddStage.PostClean]: new PostCleanValveFactory(), [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(addFactories, stage); }
const factories: Readonly<Record<ActionType, ValveReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddValveFactory(),
  [ActionType.Dropwise]: unsupported, [ActionType.Titrate]: unsupported, [ActionType.Clean]: new StandaloneCleanValveFactory(),
  [ActionType.Water]: new WaterValveFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createValveReservation(input: ValveInput): ValveReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requireValve(action !== undefined);
  return factories[action.action].create(input);
}
