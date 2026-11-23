import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { DeliveredPostCleanContext } from "../../../actions/cleaning/index.js";
import { type CleanWaitInput, type CleanWaitDecision, prepareWait } from "../shared/index.js";

export function prepareDeliveredPostCleanWait(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision {
  const context = DeliveredPostCleanContext.createFilled(input);
  return prepareWait(input, context, context.definition.snapshot.actions.post_clean.aspirate.delta_steps, commit_id, correlation);
}
