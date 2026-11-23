import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { AddPreCleanContext, AddPostCleanContext } from "../../../actions/cleaning/index.js";
import { type CleanWaitInput, type CleanWaitDecision, prepareWait } from "../shared/index.js";

export function prepareCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = AddPreCleanContext.create(input);
  return prepareWait(input, context, context.definition.snapshot.actions.pre_clean.aspirate.delta_steps, commit_id, correlation);
}

export function preparePostCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = AddPostCleanContext.createFilled(input);
  return prepareWait(input, context, context.definition.snapshot.actions.post_clean.aspirate.delta_steps, commit_id, correlation);
}
