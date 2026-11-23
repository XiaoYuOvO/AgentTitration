import { CleanCycleLiftHandler, createCleanStages } from "../shared/index.js";
import { preparePostCleanCycleCommit } from "./post-clean-cycle.js";

export const postCleanStages = createCleanStages(new CleanCycleLiftHandler(preparePostCleanCycleCommit));
