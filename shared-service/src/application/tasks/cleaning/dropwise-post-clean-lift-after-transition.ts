import type { ActiveDropwiseProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwisePostCleanPostLiftContext } from "../../actions/dropwise-post-clean-lift-after.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class DropwisePostCleanPostLiftReservation extends SubprogressPositionReservation<ActiveDropwiseProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanPostLiftReservation {
    const context = DropwisePostCleanPostLiftContext.create(input, fixed);
    return new DropwisePostCleanPostLiftReservation(input, context, context.clean.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } }));
  }
}
export function prepareDropwisePostCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(DropwisePostCleanPostLiftContext.create(input), input.now_ms, commit_id, correlation);
}
