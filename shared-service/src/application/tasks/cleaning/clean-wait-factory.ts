import { AddStage, DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { requirePreClean as check, CleanPositionError } from "../../actions/pre-clean-context.js";
import { prepareCleanWait, preparePostCleanWait, prepareDropwisePostCleanWait } from "./clean-wait.js";
import { prepareStandaloneCleanWait } from "./standalone-clean-wait.js";
import type { CleanWaitInput, CleanWaitDecision } from "./clean-wait.js";

abstract class CleanWaitFactory { abstract prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision; }
class PreCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareCleanWait(input, commit_id, correlation); }
}
class PostCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return preparePostCleanWait(input, commit_id, correlation); }
}
class UnsupportedWaitFactory extends CleanWaitFactory { override prepare(): never { throw new CleanPositionError(); } }
const unsupported = new UnsupportedWaitFactory();
const factories: Readonly<Record<AddStage, CleanWaitFactory>> = Object.freeze({
  [AddStage.Inspect]: unsupported, [AddStage.PreClean]: new PreCleanWaitFactory(), [AddStage.Source]: unsupported, [AddStage.Aspirate]: unsupported,
  [AddStage.Target]: unsupported, [AddStage.Dispense]: unsupported, [AddStage.PostClean]: new PostCleanWaitFactory(), [AddStage.Done]: unsupported,
});
function isAddStage(stage: string): stage is AddStage { return Object.hasOwn(factories, stage); }
class AddCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
    const progress = input.task.value.progress; check(progress?.action === ActionType.Add && !progress.completed && isAddStage(progress.stage));
    return factories[progress.stage].prepare(input, commit_id, correlation);
  }
}
class DropwisePostCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareDropwisePostCleanWait(input, commit_id, correlation); }
}
const dropwiseFactories: Readonly<Record<DropwiseStage, CleanWaitFactory>> = Object.freeze({
  [DropwiseStage.Inspect]: unsupported, [DropwiseStage.Source]: unsupported, [DropwiseStage.Aspirate]: unsupported, [DropwiseStage.Target]: unsupported,
  [DropwiseStage.Dispense]: unsupported, [DropwiseStage.Interval]: unsupported, [DropwiseStage.PostClean]: new DropwisePostCleanWaitFactory(), [DropwiseStage.Done]: unsupported,
});
function isDropwiseStage(stage: string): stage is DropwiseStage { return Object.hasOwn(dropwiseFactories, stage); }
class DropwiseCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
    const progress = input.task.value.progress; check(progress?.action === ActionType.Dropwise && !progress.completed && isDropwiseStage(progress.stage));
    return dropwiseFactories[progress.stage].prepare(input, commit_id, correlation);
  }
}
class StandaloneCleanWaitFactory extends CleanWaitFactory {
  override prepare(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return prepareStandaloneCleanWait(input, commit_id, correlation); }
}
const actions: Readonly<Record<ActionType, CleanWaitFactory>> = Object.freeze({
  [ActionType.Start]: unsupported, [ActionType.Add]: new AddCleanWaitFactory(), [ActionType.Dropwise]: new DropwiseCleanWaitFactory(),
  [ActionType.Titrate]: unsupported, [ActionType.Clean]: new StandaloneCleanWaitFactory(), [ActionType.Water]: unsupported,
  [ActionType.Uv]: unsupported, [ActionType.Shake]: unsupported, [ActionType.Wait]: unsupported,
});
export function prepareCleanWaitCommit(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const action = input.task.value.plan.move_list[input.task.value.action_index]; check(action !== undefined);
  return actions[action.action].prepare(input, commit_id, correlation);
}
