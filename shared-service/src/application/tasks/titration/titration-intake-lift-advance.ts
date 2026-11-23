import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { TitrationIntakeLiftContext } from "../../actions/titration/index.js";
import { advancePositionFrom, type PositionTransitionInput } from "../primitives/index.js";

export function prepareTitrationIntakeLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(TitrationIntakeLiftContext.create(input), input.now_ms, commit_id, correlation);
}
