import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionDecisionKind } from "../../actions/transfer-position.js";
import { positionAdvanceDraft } from "../primitives/position-effect-draft.js";
import { requirePosition as check, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import { waterPositionDecision } from "./water-position-state.js";
import type { WaterPositionInput } from "./water-position-transition.js";

export function prepareWaterPositionAdvance(input: WaterPositionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
  const task = definition.current(input.task); check(task !== undefined);
  const { actionProgress, decision } = waterPositionDecision({ ...input, task }, definition);
  check(decision.kind === TransferPositionDecisionKind.Advance, WaterPositionErrorCode.PreconditionFailed);
  check(actionProgress.node_index < Number.MAX_SAFE_INTEGER);
  const progress = { ...actionProgress, node_index: actionProgress.node_index + 1, transfer_progress: decision.next_progress, dependency_versions: decision.dependency_versions };
  return positionAdvanceDraft({ ...input, task }, progress, commit_id, correlation);
}
