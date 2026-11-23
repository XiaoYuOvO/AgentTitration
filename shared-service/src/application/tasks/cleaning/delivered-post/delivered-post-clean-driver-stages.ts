import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { CleanCycleLiftHandler, createCleanStages } from "../shared/index.js";
import { prepareDeliveredPostCleanCycleCommit } from "./delivered-post-clean-cycle.js";

export const deliveredPostCleanStages = createCleanStages(new CleanCycleLiftHandler<ActionType.Dropwise | ActionType.Titrate>(prepareDeliveredPostCleanCycleCommit));
