import type { ActionType } from "../../../../../contracts/src/plan.js";
import { CleanDriver } from "./clean-driver.js";
import type { DeliveredPostCleanDriverOptions } from "./delivered-post-clean-driver-execution.js";
import { DeliveredPostCleanDriverScope } from "./delivered-post-clean-driver-scope.js";
import type { PostCleanDriverOptions } from "./post-clean-driver-execution.js";
import { PostCleanDriverScope } from "./post-clean-driver-scope.js";
import type { PreCleanDriverOptions } from "./pre-clean-driver-execution.js";
import { PreCleanDriverScope } from "./pre-clean-driver-scope.js";
import type { StandaloneCleanDriverOptions } from "./standalone-clean-driver-execution.js";
import { StandaloneCleanDriverScope } from "./standalone-clean-driver-scope.js";

export class DeliveredPostCleanDriver extends CleanDriver<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: DeliveredPostCleanDriverOptions) { super(options, new DeliveredPostCleanDriverScope()); }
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
