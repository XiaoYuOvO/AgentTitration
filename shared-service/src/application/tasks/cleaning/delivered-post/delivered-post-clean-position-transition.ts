import { type DeliveredCleanProgress, DeliveredPostCleanPositionContext } from "../../../actions/cleaning/index.js";
import { SubprogressPositionReservation, advancePositionFrom, type PositionTransitionInput } from "../../primitives/index.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";

export class DeliveredPostCleanPositionReservation extends SubprogressPositionReservation<DeliveredCleanProgress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanPositionReservation {
    const context = DeliveredPostCleanPositionContext.create(input, fixed);
    return new DeliveredPostCleanPositionReservation(input, context, context.clean.node_id, unit => ({ ...context.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions,
      clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } }));
  }
}
export function prepareDeliveredPostCleanPositionAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft {
  return advancePositionFrom(DeliveredPostCleanPositionContext.create(input), input.now_ms, commit_id, correlation);
}
