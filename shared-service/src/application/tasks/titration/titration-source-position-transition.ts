import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TitrationSourcePositionContext } from "../../actions/titration-source-position.js";
import { advancePositionFrom } from "../primitives/position-effect-draft.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

export class TitrationSourcePositionReservation extends SubprogressPositionReservation<ActiveTitrationProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): TitrationSourcePositionReservation {
    const context = TitrationSourcePositionContext.create(input, fixed);
    return new TitrationSourcePositionReservation(input, context, context.transfer.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      transfer_progress: { ...context.transfer, pending_unit_id: unit.unit_id } }));
  }
}
export function prepareTitrationSourcePositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(TitrationSourcePositionContext.create(input), input.now_ms, commit_id, correlation);
}
