import type { ActionType } from "../../../../contracts/src/plan.js";
import { CleanDriver } from "./clean-driver.js";
import type { DropwisePostCleanDriverOptions } from "./dropwise-post-clean-driver-execution.js";
import { DropwisePostCleanDriverScope } from "./dropwise-post-clean-driver-scope.js";

export class DropwisePostCleanDriver extends CleanDriver<ActionType.Dropwise> {
  constructor(options: DropwisePostCleanDriverOptions) { super(options, new DropwisePostCleanDriverScope()); }
}
