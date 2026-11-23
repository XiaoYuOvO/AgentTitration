import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { CleanDriver, type CleanDriverOptions as DeliveredPostCleanDriverOptions } from "../shared/index.js";
import { DeliveredPostCleanDriverScope } from "./delivered-post-clean-driver-scope.js";

export class DeliveredPostCleanDriver extends CleanDriver<ActionType.Dropwise | ActionType.Titrate> {
  constructor(options: DeliveredPostCleanDriverOptions) { super(options, new DeliveredPostCleanDriverScope()); }
}
