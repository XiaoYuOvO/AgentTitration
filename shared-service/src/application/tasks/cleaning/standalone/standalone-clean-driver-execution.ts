import type { ActionType } from "../../../../../../contracts/src/plan.js";
import type { CleanDriverRequest, CleanDriverOptions, CleanDriverResult } from "../shared/index.js";

export { CleanDriverStatus as StandaloneCleanDriverStatus, CleanDriverCode as StandaloneCleanDriverCode } from "../shared/index.js";
export type StandaloneCleanDriverRequest = CleanDriverRequest<ActionType.Clean>;
export type StandaloneCleanDriverOptions = CleanDriverOptions;
export type StandaloneCleanDriverResult = CleanDriverResult;
