import { CleanDriver } from "./clean-driver.js";
import type { PostCleanDriverOptions } from "./post-clean-driver-execution.js";
import { PostCleanDriverScope } from "./post-clean-driver-scope.js";

export class PostCleanDriver extends CleanDriver {
  constructor(options: PostCleanDriverOptions) { super(options, new PostCleanDriverScope()); }
}
