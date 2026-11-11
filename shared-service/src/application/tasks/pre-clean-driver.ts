import { CleanDriver } from "./clean-driver.js";
import type { PreCleanDriverOptions } from "./pre-clean-driver-execution.js";
import { PreCleanDriverScope } from "./pre-clean-driver-scope.js";

export class PreCleanDriver extends CleanDriver {
  constructor(options: PreCleanDriverOptions) { super(options, new PreCleanDriverScope()); }
}
