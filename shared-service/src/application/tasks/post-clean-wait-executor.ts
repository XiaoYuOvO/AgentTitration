import type { Correlation } from "../../../../contracts/src/journal.js";
import { CleanWaitExecutor } from "./clean-wait-executor.js";
import { preparePostCleanWait } from "./clean-wait.js";
import type { CleanWaitInput, CleanWaitDecision } from "./clean-wait.js";

export class PostCleanWaitExecutor extends CleanWaitExecutor {
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return preparePostCleanWait(input, commit_id, correlation); }
}
