import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import { PostCleanPositionContext } from "../../../actions/cleaning/index.js";
import { advancePositionFrom, type PositionTransitionInput } from "../../primitives/index.js";

export function preparePostCleanPositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(PostCleanPositionContext.create(input), input.now_ms, commit_id, correlation);
}
