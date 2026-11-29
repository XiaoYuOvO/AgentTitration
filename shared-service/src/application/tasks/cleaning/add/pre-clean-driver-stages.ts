import type { PreCleanAction } from "../../../actions/cleaning/index.js";
import { CleanCycleLiftHandler, createCleanStages } from "../shared/index.js";
import { prepareAttachedPreCleanCycle } from "./pre-clean-cycle.js";

export const preCleanStages = createCleanStages(new CleanCycleLiftHandler<PreCleanAction>(prepareAttachedPreCleanCycle));
