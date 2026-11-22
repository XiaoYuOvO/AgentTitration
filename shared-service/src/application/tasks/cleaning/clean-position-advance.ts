import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { AddCleanPositionContext } from "../../actions/cleaning/index.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export function prepareCleanPositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(AddCleanPositionContext.create(input), input.now_ms, commit_id, correlation);
}
