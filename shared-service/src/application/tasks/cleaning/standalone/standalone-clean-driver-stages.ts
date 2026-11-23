import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { CleanCycleLiftHandler, createCleanStages } from "../shared/index.js";
import { prepareStandaloneCleanCycle } from "./standalone-clean-cycle.js";

export const standaloneCleanStages = createCleanStages(new CleanCycleLiftHandler<ActionType.Clean>((input, identity) =>
  prepareStandaloneCleanCycle(input, identity.commit_id, { ...identity.correlation, operation_id: identity.operation_id })));
