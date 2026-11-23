import type { Correlation } from "../../../../../../contracts/src/journal.js";
import { CleanWaitExecutor } from "./pre-clean-wait-executor.js";
import { preparePostCleanWait } from "./add-clean-wait.js";
import type { CleanWaitDecision, CleanWaitInput } from "../shared/index.js";

export class PostCleanWaitExecutor extends CleanWaitExecutor {
  protected override decide(input: CleanWaitInput, commit_id: string, correlation: Correlation): CleanWaitDecision { return preparePostCleanWait(input, commit_id, correlation); }
}
