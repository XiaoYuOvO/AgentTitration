import { ActionType } from "../../../../../contracts/src/plan.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { AddIntakeValveReservation } from "../transfer/add-intake-valve-transition.js";
import { DropwisePostCleanDispenseValveReservation } from "../cleaning/dropwise-post-clean-dispense-valve-transition.js";
import { DropwisePostCleanIntakeValveReservation } from "../cleaning/dropwise-post-clean-intake-valve-transition.js";
import { DropwiseIntakeValveReservation } from "../transfer/dropwise-intake-valve-transition.js";
import { TitrationDispenseValveReservation } from "../titration/titration-dispense-valve-transition.js";
import { TitrationIntakeValveReservation } from "../titration/titration-intake-valve-transition.js";
import { DropwiseDispenseValveReservation } from "../transfer/dropwise-dispense-valve-transition.js";
import { AddDispenseValveReservation } from "../transfer/add-dispense-valve-transition.js";
import { ValveContextError, ValveContextErrorCode, requireValve } from "../../actions/valve-context-support.js";
import { CleanValveReservation } from "../cleaning/clean-valve-transition.js";
import { WaterValveReservation } from "../transfer/water-valve-transition.js";
import { StandaloneCleanIntakeValveReservation } from "../cleaning/standalone-clean-intake-valve-transition.js";
import { StandaloneCleanDispenseValveReservation } from "../cleaning/standalone-clean-dispense-valve-transition.js";
import type { ValveInput } from "./valve-transition-support.js";

export type ValveReservation = TitrationDispenseValveReservation | TitrationIntakeValveReservation | DropwisePostCleanDispenseValveReservation | DropwisePostCleanIntakeValveReservation | DropwiseDispenseValveReservation | DropwiseIntakeValveReservation | WaterValveReservation | CleanValveReservation | AddIntakeValveReservation | AddDispenseValveReservation | StandaloneCleanIntakeValveReservation | StandaloneCleanDispenseValveReservation;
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
  override create(): never { throw new ValveContextError(ValveContextErrorCode.InvalidState); }
}
class AddIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): AddIntakeValveReservation { return AddIntakeValveReservation.create(input); }
}
class DropwiseIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): DropwiseIntakeValveReservation { return DropwiseIntakeValveReservation.create(input); }
}
class DropwiseDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): DropwiseDispenseValveReservation { return DropwiseDispenseValveReservation.create(input); }
}
class DropwisePostCleanIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): DropwisePostCleanIntakeValveReservation { return DropwisePostCleanIntakeValveReservation.create(input); }
}
class DropwisePostCleanDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): DropwisePostCleanDispenseValveReservation { return DropwisePostCleanDispenseValveReservation.create(input); }
}
class DropwisePostCleanValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Dropwise && !progress.completed && progress.stage === DropwiseStage.PostClean && progress.clean_progress !== null);
    return dropwisePostCleanFactories[progress.clean_progress.stage].create(input);
  }
}
class DropwiseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Dropwise && !progress.completed && isDropwiseStage(progress.stage));
    return dropwiseFactories[progress.stage].create(input);
  }
}
class TitrationIntakeValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): TitrationIntakeValveReservation { return TitrationIntakeValveReservation.create(input); }
}
class TitrationDispenseValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): TitrationDispenseValveReservation { return TitrationDispenseValveReservation.create(input); }
}
class TitrationRefillValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Titrate && !progress.completed && progress.refill_stage !== null);
    return refillFactories[progress.refill_stage].create(input);
  }
}
class TitrationValveFactory extends ValveReservationFactory {
  override create(input: ValveInput): ValveReservation {
    const progress = input.task.value.progress;
    requireValve(progress?.action === ActionType.Titrate && !progress.completed && isTitrationStage(progress.stage));
    return titrationFactories[progress.stage].create(input);
  }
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
const refillFactories: Readonly<Record<RefillStage, ValveReservationFactory>> = Object.freeze({
  [RefillStage.Inspect]: unsupported, [RefillStage.Lift]: unsupported, [RefillStage.Source]: unsupported, [RefillStage.LowerSource]: unsupported,
  [RefillStage.IntakeValve]: new TitrationIntakeValveFactory(), [RefillStage.Aspirate]: unsupported, [RefillStage.LiftAfter]: unsupported,
  [RefillStage.Target]: unsupported, [RefillStage.LowerTarget]: unsupported, [RefillStage.DispenseValve]: new TitrationDispenseValveFactory(), [RefillStage.Done]: unsupported,
});
const titrationFactories: Readonly<Record<TitrationStage, ValveReservationFactory>> = Object.freeze({
  [TitrationStage.Inspect]: unsupported, [TitrationStage.Source]: new TitrationIntakeValveFactory(), [TitrationStage.Aspirate]: unsupported,
  [TitrationStage.Target]: new TitrationDispenseValveFactory(), [TitrationStage.Vision]: unsupported, [TitrationStage.Refill]: new TitrationRefillValveFactory(),
  [TitrationStage.FinalReview]: unsupported, [TitrationStage.Residue]: unsupported, [TitrationStage.PostClean]: unsupported, [TitrationStage.Done]: unsupported,
});
function isTitrationStage(stage: string): stage is TitrationStage { return Object.hasOwn(titrationFactories, stage); }
const dropwiseFactories: Readonly<Record<DropwiseStage, ValveReservationFactory>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: new DropwiseIntakeValveFactory(), [DropwiseStage.Aspirate]: unsupported,
  [DropwiseStage.Target]: new DropwiseDispenseValveFactory(), [DropwiseStage.Dispense]: unsupported, [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: new DropwisePostCleanValveFactory(), [DropwiseStage.Done]: unsupported,
});
function isDropwiseStage(stage: string): stage is DropwiseStage { return Object.hasOwn(dropwiseFactories, stage); }
const dropwisePostCleanFactories: Readonly<Record<CleanStage, ValveReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: unsupported, [CleanStage.Lift]: unsupported, [CleanStage.Waste]: unsupported, [CleanStage.Lower]: unsupported,
  [CleanStage.IntakeValve]: new DropwisePostCleanIntakeValveFactory(), [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported,
  [CleanStage.DispenseValve]: new DropwisePostCleanDispenseValveFactory(), [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: unsupported, [CleanStage.Done]: unsupported,
});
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
  [ActionType.Dropwise]: new DropwiseValveFactory(), [ActionType.Titrate]: new TitrationValveFactory(), [ActionType.Clean]: new StandaloneCleanValveFactory(),
  [ActionType.Water]: new WaterValveFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function createValveReservation(input: ValveInput): ValveReservation {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; requireValve(action !== undefined);
  return factories[action.action].create(input);
}
