import { CleanCycleLiftHandler, createCleanStages } from "../shared/index.js";
import { preparePreCleanCycleCommit } from "./pre-clean-cycle.js";

export const preCleanStages = createCleanStages(new CleanCycleLiftHandler(preparePreCleanCycleCommit));
