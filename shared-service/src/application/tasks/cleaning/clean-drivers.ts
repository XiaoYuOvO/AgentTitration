import type { ActionType } from "../../../../../contracts/src/plan.js";
import { CleanDriver } from "./clean-driver.js";
import type { DropwisePostCleanDriverOptions } from "./dropwise-post-clean-driver-execution.js";
import { DropwisePostCleanDriverScope } from "./dropwise-post-clean-driver-scope.js";
import type { PostCleanDriverOptions } from "./post-clean-driver-execution.js";
import { PostCleanDriverScope } from "./post-clean-driver-scope.js";
import type { PreCleanDriverOptions } from "./pre-clean-driver-execution.js";
import { PreCleanDriverScope } from "./pre-clean-driver-scope.js";
import type { StandaloneCleanDriverOptions } from "./standalone-clean-driver-execution.js";
import { StandaloneCleanDriverScope } from "./standalone-clean-driver-scope.js";

export class DropwisePostCleanDriver extends CleanDriver<ActionType.Dropwise> {
  constructor(options: DropwisePostCleanDriverOptions) { super(options, new DropwisePostCleanDriverScope()); }
}

export class PostCleanDriver extends CleanDriver {
  constructor(options: PostCleanDriverOptions) { super(options, new PostCleanDriverScope()); }
}

export class PreCleanDriver extends CleanDriver {
  constructor(options: PreCleanDriverOptions) { super(options, new PreCleanDriverScope()); }
}

export class StandaloneCleanDriver extends CleanDriver<ActionType.Clean> {
  constructor(options: StandaloneCleanDriverOptions) { super(options, new StandaloneCleanDriverScope()); }
}
