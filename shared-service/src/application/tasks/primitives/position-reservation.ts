import { TitrationEndpointLiftReservation, prepareTitrationEndpointLiftAdvance } from "../titration/titration-endpoint-lift.js";
import { TitrationTargetPositionReservation, prepareTitrationTargetPositionAdvance } from "../titration/titration-target-position-transition.js";
import { TitrationTargetPositionQueryContext } from "../titration/titration-target-position-query.js";
import { TitrationIntakeLiftReservation } from "../titration/titration-intake-lift-transition.js";
import { prepareTitrationIntakeLiftAdvance } from "../titration/titration-intake-lift-advance.js";
import { TitrationSourcePositionReservation, prepareTitrationSourcePositionAdvance } from "../titration/titration-source-position-transition.js";
import { TitrationSourcePositionQueryContext } from "../titration/titration-source-position-query.js";
import { DropwisePostCleanLiftAfterReservation, prepareDropwisePostCleanLiftAdvance } from "../cleaning/dropwise-post-clean-lift-after-transition.js";
import { DropwisePostCleanPositionReservation, prepareDropwisePostCleanPositionAdvance } from "../cleaning/dropwise-post-clean-position-transition.js";
import { DropwisePostCleanPositionQueryContext } from "../cleaning/dropwise-post-clean-position-query.js";
import { ShakePositionReservation, prepareShakeDwellAdvance } from "../actions/shake-position-transition.js";
import { DropwiseSourcePositionReservation, prepareDropwiseSourcePositionAdvance } from "../transfer/dropwise-source-position-transition.js";
import { DropwiseSourcePositionQueryContext } from "../transfer/dropwise-source-position-query.js";
import { DropwiseTargetPositionReservation, prepareDropwiseTargetPositionAdvance } from "../transfer/dropwise-target-position-transition.js";
import { DropwiseTargetPositionQueryContext } from "../transfer/dropwise-target-position-query.js";
import { DropwiseDispenseLiftReservation } from "../transfer/dropwise-dispense-lift-transition.js";
import { prepareDropwiseDispenseLiftAdvance } from "../transfer/dropwise-dispense-lift-advance.js";
import { DropwiseIntakeLiftReservation } from "../transfer/dropwise-intake-lift-transition.js";
import { prepareDropwiseIntakeLiftAdvance } from "../transfer/dropwise-intake-lift-advance.js";
import { StandaloneCleanPositionReservation } from "../cleaning/standalone-clean-position-transition.js";
import { StandaloneCleanLiftAfterReservation } from "../cleaning/standalone-clean-lift-after-transition.js";
import { prepareStandaloneCleanLiftAdvance } from "../cleaning/standalone-clean-lift-after-advance.js";
import { StandaloneCleanPositionQueryContext } from "../cleaning/standalone-clean-position-query.js";
import { prepareStandaloneCleanPositionAdvance } from "../cleaning/standalone-clean-position-advance.js";
import { AddDispenseLiftReservation } from "../transfer/add-dispense-lift-transition.js";
import { prepareAddDispenseLiftAdvance } from "../transfer/add-dispense-lift-advance.js";
import { AddTargetPositionReservation } from "../transfer/add-target-position-transition.js";
import { prepareAddTargetPositionAdvance } from "../transfer/add-target-position-advance.js";
import { AddTargetPositionQueryContext } from "../transfer/add-target-position-query.js";
import { AddIntakeLiftReservation } from "../transfer/add-intake-lift-transition.js";
import { prepareAddIntakeLiftAdvance } from "../transfer/add-intake-lift-advance.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { AddStage, DropwiseStage, TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../contracts/src/action-subprogress.js";
import { RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { preparePostCleanLiftAdvance } from "../cleaning/post-clean-lift-advance.js";
import { AddSourcePositionReservation } from "../transfer/add-source-position-transition.js";
import { prepareAddSourcePositionAdvance } from "../transfer/add-source-position-advance.js";
import { AddSourcePositionQueryContext } from "../transfer/add-source-position-query.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { prepareCleanPositionAdvance } from "../cleaning/clean-position-advance.js";
import { preparePostCleanPositionAdvance } from "../cleaning/post-clean-position-advance.js";
import { CleanPositionQueryContext } from "../cleaning/clean-position-query.js";
import { WaterPositionQueryContext } from "../transfer/water-position-query.js";
import type { PositionQueryContext } from "./position-query-support.js";
import { prepareWaterPositionAdvance } from "../transfer/water-position-advance.js";
import { CleanPositionReservation } from "../cleaning/clean-position-transition.js";
import { requirePosition, WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionTransitionInput } from "./position-transition-support.js";
import { WaterPositionReservation } from "../transfer/water-position-transition.js";

export type PositionReservation = TitrationEndpointLiftReservation | TitrationTargetPositionReservation | TitrationIntakeLiftReservation | TitrationSourcePositionReservation | DropwisePostCleanLiftAfterReservation | DropwisePostCleanPositionReservation | DropwiseDispenseLiftReservation | DropwiseTargetPositionReservation | DropwiseIntakeLiftReservation | DropwiseSourcePositionReservation | ShakePositionReservation | StandaloneCleanPositionReservation | StandaloneCleanLiftAfterReservation | WaterPositionReservation | CleanPositionReservation | AddSourcePositionReservation | AddIntakeLiftReservation | AddTargetPositionReservation | AddDispenseLiftReservation;
abstract class PositionReservationFactory {
  abstract create(input: PositionTransitionInput): PositionReservation;
  abstract query(input: PositionTransitionInput): PositionQueryContext;
  abstract advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft;
}
class ShakePositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): ShakePositionReservation { return ShakePositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareShakeDwellAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class StandaloneCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): StandaloneCleanPositionReservation { return StandaloneCleanPositionReservation.create(input); }
  override query(input: PositionTransitionInput): StandaloneCleanPositionQueryContext { return StandaloneCleanPositionQueryContext.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanPositionAdvance(input, commit_id, correlation); }
}
class StandaloneCleanLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): StandaloneCleanLiftAfterReservation { return StandaloneCleanLiftAfterReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareStandaloneCleanLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class StandaloneCleanStageFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    if (input.task.value.status === TaskStatus.Accepted) return initialStandaloneClean;
    const progress = input.task.value.progress; requirePosition(progress?.action === ActionType.Clean && !progress.completed);
    return standaloneCleanFactories[progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class WaterPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): WaterPositionReservation { return WaterPositionReservation.create(input); }
  override query(input: PositionTransitionInput): WaterPositionQueryContext { return WaterPositionQueryContext.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareWaterPositionAdvance(input, commit_id, correlation); }
}
class PreCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.create(input); }
  override query(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareCleanPositionAdvance(input, commit_id, correlation); }
}
class InitialPostCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPost(input); }
  override query(input: PositionTransitionInput): CleanPositionQueryContext { return CleanPositionQueryContext.createPost(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanPositionAdvance(input, commit_id, correlation); }
}
class PostCleanLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): CleanPositionReservation { return CleanPositionReservation.createPostLift(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return preparePostCleanLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class PostCleanPositionFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress;
    requirePosition(progress?.action === ActionType.Add && !progress.completed && progress.clean_progress !== null && isPostCleanStage(progress.clean_progress.stage));
    return postCleanFactories[progress.clean_progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class UnsupportedPositionFactory extends PositionReservationFactory {
  override create(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override advance(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class SourcePositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): AddSourcePositionReservation { return AddSourcePositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddSourcePositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): AddSourcePositionQueryContext { return AddSourcePositionQueryContext.create(input); }
}
class DropwiseSourcePositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwiseSourcePositionReservation { return DropwiseSourcePositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseSourcePositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): DropwiseSourcePositionQueryContext { return DropwiseSourcePositionQueryContext.create(input); }
}
class TitrationSourcePositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): TitrationSourcePositionReservation { return TitrationSourcePositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationSourcePositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): TitrationSourcePositionQueryContext { return TitrationSourcePositionQueryContext.create(input); }
}
class TitrationIntakeLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): TitrationIntakeLiftReservation { return TitrationIntakeLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationIntakeLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class TitrationEndpointLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): TitrationEndpointLiftReservation { return TitrationEndpointLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationEndpointLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class TitrationTargetPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): TitrationTargetPositionReservation { return TitrationTargetPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareTitrationTargetPositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): TitrationTargetPositionQueryContext { return TitrationTargetPositionQueryContext.create(input); }
}
class TitrationRefillPositionFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress;
    requirePosition(progress?.action === ActionType.Titrate && !progress.completed && progress.refill_stage !== null);
    return titrationRefillFactories[progress.refill_stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class TitrationPositionFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress; requirePosition(progress?.action === ActionType.Titrate && !progress.completed && isTitrationStage(progress.stage)); return titrationFactories[progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class DropwiseIntakeLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwiseIntakeLiftReservation { return DropwiseIntakeLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseIntakeLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class DropwiseTargetPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwiseTargetPositionReservation { return DropwiseTargetPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseTargetPositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): DropwiseTargetPositionQueryContext { return DropwiseTargetPositionQueryContext.create(input); }
}
class DropwiseDispenseLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwiseDispenseLiftReservation { return DropwiseDispenseLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwiseDispenseLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class DropwisePostCleanPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwisePostCleanPositionReservation { return DropwisePostCleanPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwisePostCleanPositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): DropwisePostCleanPositionQueryContext { return DropwisePostCleanPositionQueryContext.create(input); }
}
class DropwisePostCleanLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): DropwisePostCleanLiftAfterReservation { return DropwisePostCleanLiftAfterReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareDropwisePostCleanLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class DropwisePostCleanStageFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress; requirePosition(progress?.action === ActionType.Dropwise && !progress.completed && progress.clean_progress !== null);
    return dropwisePostCleanFactories[progress.clean_progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class DropwisePositionFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress; requirePosition(progress?.action === ActionType.Dropwise && !progress.completed && isDropwiseStage(progress.stage)); return dropwiseFactories[progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
class IntakeLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): AddIntakeLiftReservation { return AddIntakeLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddIntakeLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class TargetPositionFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): AddTargetPositionReservation { return AddTargetPositionReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddTargetPositionAdvance(input, commit_id, correlation); }
  override query(input: PositionTransitionInput): AddTargetPositionQueryContext { return AddTargetPositionQueryContext.create(input); }
}
class DispenseLiftFactory extends PositionReservationFactory {
  override create(input: PositionTransitionInput): AddDispenseLiftReservation { return AddDispenseLiftReservation.create(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return prepareAddDispenseLiftAdvance(input, commit_id, correlation); }
  override query(): never { throw new WaterPositionError(WaterPositionErrorCode.InvalidState); }
}
class AddPositionFactory extends PositionReservationFactory {
  private factory(input: PositionTransitionInput): PositionReservationFactory {
    const progress = input.task.value.progress; requirePosition(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage)); return addFactories[progress.stage];
  }
  override create(input: PositionTransitionInput): PositionReservation { return this.factory(input).create(input); }
  override query(input: PositionTransitionInput): PositionQueryContext { return this.factory(input).query(input); }
  override advance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft { return this.factory(input).advance(input, commit_id, correlation); }
}
const unsupported = new UnsupportedPositionFactory(), initialPostClean = new InitialPostCleanPositionFactory();
const initialStandaloneClean = new StandaloneCleanPositionFactory();
const refillSource = new TitrationSourcePositionFactory(), refillTarget = new TitrationTargetPositionFactory();
const titrationRefillFactories: Readonly<Record<RefillStage, PositionReservationFactory>> = Object.freeze({
  [RefillStage.Inspect]: unsupported, [RefillStage.Lift]: refillSource, [RefillStage.Source]: refillSource, [RefillStage.LowerSource]: refillSource,
  [RefillStage.IntakeValve]: unsupported, [RefillStage.Aspirate]: unsupported, [RefillStage.LiftAfter]: new TitrationIntakeLiftFactory(),
  [RefillStage.Target]: refillTarget, [RefillStage.LowerTarget]: refillTarget, [RefillStage.DispenseValve]: unsupported, [RefillStage.Done]: unsupported,
});
const titrationFactories: Readonly<Record<TitrationStage, PositionReservationFactory>> = Object.freeze({
  [TitrationStage.Inspect]: unsupported, [TitrationStage.Source]: new TitrationSourcePositionFactory(), [TitrationStage.Aspirate]: new TitrationIntakeLiftFactory(),
  [TitrationStage.Target]: new TitrationTargetPositionFactory(), [TitrationStage.Vision]: unsupported, [TitrationStage.Refill]: new TitrationRefillPositionFactory(), [TitrationStage.FinalReview]: unsupported,
  [TitrationStage.Residue]: unsupported, [TitrationStage.PostClean]: new TitrationEndpointLiftFactory(), [TitrationStage.Done]: unsupported,
});
function isTitrationStage(stage: string): stage is TitrationStage { return Object.hasOwn(titrationFactories, stage); }
const dropwiseFactories: Readonly<Record<DropwiseStage, PositionReservationFactory>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: new DropwiseSourcePositionFactory(), [DropwiseStage.Aspirate]: new DropwiseIntakeLiftFactory(),
  [DropwiseStage.Target]: new DropwiseTargetPositionFactory(), [DropwiseStage.Dispense]: new DropwiseDispenseLiftFactory(), [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: new DropwisePostCleanStageFactory(), [DropwiseStage.Done]: unsupported,
});
function isDropwiseStage(stage: string): stage is DropwiseStage { return Object.hasOwn(dropwiseFactories, stage); }
const initialDropwisePostClean = new DropwisePostCleanPositionFactory();
const dropwisePostCleanFactories: Readonly<Record<CleanStage, PositionReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: initialDropwisePostClean, [CleanStage.Lift]: initialDropwisePostClean, [CleanStage.Waste]: initialDropwisePostClean, [CleanStage.Lower]: initialDropwisePostClean,
  [CleanStage.IntakeValve]: unsupported, [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported, [CleanStage.DispenseValve]: unsupported,
  [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: new DropwisePostCleanLiftFactory(), [CleanStage.Done]: unsupported,
});
const standaloneCleanFactories: Readonly<Record<CleanStage, PositionReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: initialStandaloneClean, [CleanStage.Lift]: initialStandaloneClean, [CleanStage.Waste]: initialStandaloneClean, [CleanStage.Lower]: initialStandaloneClean,
  [CleanStage.IntakeValve]: unsupported, [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported, [CleanStage.DispenseValve]: unsupported,
  [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: new StandaloneCleanLiftFactory(), [CleanStage.Done]: unsupported,
});
const postCleanFactories: Readonly<Record<CleanStage, PositionReservationFactory>> = Object.freeze({
  [CleanStage.Inspect]: initialPostClean, [CleanStage.Lift]: initialPostClean, [CleanStage.Waste]: initialPostClean, [CleanStage.Lower]: initialPostClean,
  [CleanStage.IntakeValve]: unsupported, [CleanStage.Aspirate]: unsupported, [CleanStage.Settle]: unsupported, [CleanStage.DispenseValve]: unsupported,
  [CleanStage.ParallelDispense]: unsupported, [CleanStage.LiftAfter]: new PostCleanLiftFactory(), [CleanStage.Done]: unsupported,
});
function isPostCleanStage(stage: string): stage is CleanStage { return Object.hasOwn(postCleanFactories, stage); }
const addFactories: Readonly<Record<AddStage, PositionReservationFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: new PreCleanPositionFactory(), [AddStage.Source]: new SourcePositionFactory(),
  [AddStage.Aspirate]: new IntakeLiftFactory(), [AddStage.Target]: new TargetPositionFactory(), [AddStage.Dispense]: new DispenseLiftFactory(), [AddStage.PostClean]: new PostCleanPositionFactory(), [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(addFactories, stage); }
const factories: Readonly<Record<ActionType, PositionReservationFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddPositionFactory(),
  [ActionType.Dropwise]: new DropwisePositionFactory(), [ActionType.Titrate]: new TitrationPositionFactory(), [ActionType.Clean]: new StandaloneCleanStageFactory(),
  [ActionType.Water]: new WaterPositionFactory(), [ActionType.Uv]: unsupported,
  [ActionType.Shake]: new ShakePositionFactory(), [ActionType.Wait]: unsupported,
});
function positionFactory(input: PositionTransitionInput): PositionReservationFactory {
  const action = input.task.value.plan.move_list[input.task.value.action_index];
  requirePosition(action !== undefined); return factories[action.action];
}
export function createPositionReservation(input: PositionTransitionInput): PositionReservation { return positionFactory(input).create(input); }
export function createPositionQueryContext(input: PositionTransitionInput): PositionQueryContext { return positionFactory(input).query(input); }
export function preparePositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return positionFactory(input).advance(input, commit_id, correlation);
}
