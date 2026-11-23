import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import { StandaloneCleanPostLiftContext } from "../../../actions/cleaning/index.js";
import { advancePositionFrom, type PositionTransitionInput } from "../../primitives/index.js";

export function prepareStandaloneCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(StandaloneCleanPostLiftContext.create(input), input.now_ms, commit_id, correlation);
}
