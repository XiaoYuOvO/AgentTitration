import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { CleanDriver } from "../shared/index.js";
import type { StandaloneCleanDriverOptions } from "./standalone-clean-driver-execution.js";
import { StandaloneCleanDriverScope } from "./standalone-clean-driver-scope.js";

export class StandaloneCleanDriver extends CleanDriver<ActionType.Clean> {
  constructor(options: StandaloneCleanDriverOptions) { super(options, new StandaloneCleanDriverScope()); }
}
