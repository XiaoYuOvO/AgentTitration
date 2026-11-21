import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { StandaloneCleanLiftAfterContext } from "../../actions/standalone-clean-lift-after.js";
import { TransferPositionDecisionKind } from "../../actions/position-motion.js";
import { positionAdvanceDraft } from "../primitives/position-effect-draft.js";
import { requirePosition, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export function prepareStandaloneCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const context = StandaloneCleanLiftAfterContext.create(input), decision = context.decide();
  requirePosition(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  return positionAdvanceDraft({ ...input, task: context.task, device: context.device }, decision.next_progress, commit_id, correlation);
}
