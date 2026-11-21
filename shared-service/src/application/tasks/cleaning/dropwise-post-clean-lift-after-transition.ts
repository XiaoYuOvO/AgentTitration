import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DropwisePostCleanLiftAfterContext } from "../../actions/dropwise-post-clean-lift-after.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Parent = DropwisePostCleanLiftAfterContext["progress"];
export class DropwisePostCleanLiftAfterReservation extends SubprogressPositionReservation<Parent> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DropwisePostCleanLiftAfterReservation {
    const context = DropwisePostCleanLiftAfterContext.create(input, fixed);
    return new DropwisePostCleanLiftAfterReservation(input, context, context.clean.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } }));
  }
}
export function prepareDropwisePostCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(DropwisePostCleanLiftAfterContext.create(input), input.now_ms, commit_id, correlation);
}
