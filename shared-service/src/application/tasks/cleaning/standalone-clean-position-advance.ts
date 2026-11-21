import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { StandaloneCleanPositionContext } from "../../actions/standalone-clean-position.js";
import { TransferPositionDecisionKind } from "../../actions/position-motion.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { initialStandaloneCleanTask } from "./standalone-clean-start.js";
import { positionAdvanceDraft } from "../primitives/position-effect-draft.js";
import { requirePosition, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export function prepareStandaloneCleanPositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const definition = ValidatedTaskDefinition.create(input.task); requirePosition(definition !== undefined);
  const current = definition.current(input.task); requirePosition(current !== undefined);
  const task = initialStandaloneCleanTask(current, input.device, input.parent_node_id, input.now_ms);
  const context = StandaloneCleanPositionContext.create({ task, device: input.device }, definition), decision = context.decide();
  requirePosition(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  return positionAdvanceDraft({ ...input, task: context.task, device: context.device }, decision.next_progress, commit_id, correlation);
}
