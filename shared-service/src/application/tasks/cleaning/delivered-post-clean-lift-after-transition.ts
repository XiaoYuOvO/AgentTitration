import type { DeliveredCleanProgress } from "../../actions/delivered-clean-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { DeliveredPostCleanPostLiftContext } from "../../actions/delivered-post-clean-lift-after.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class DeliveredPostCleanPostLiftReservation extends SubprogressPositionReservation<DeliveredCleanProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanPostLiftReservation {
    const context = DeliveredPostCleanPostLiftContext.create(input, fixed);
    return new DeliveredPostCleanPostLiftReservation(input, context, context.clean.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } }));
  }
}
export function prepareDeliveredPostCleanLiftAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(DeliveredPostCleanPostLiftContext.create(input), input.now_ms, commit_id, correlation);
}
