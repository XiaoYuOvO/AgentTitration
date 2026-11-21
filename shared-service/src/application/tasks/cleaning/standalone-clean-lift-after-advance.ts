import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { StandaloneCleanPostLiftContext } from "../../actions/standalone-clean-lift-after.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export function prepareStandaloneCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(StandaloneCleanPostLiftContext.create(input), input.now_ms, commit_id, correlation);
}
