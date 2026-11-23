import { type DeliveredCleanProgress, DeliveredPostCleanPostLiftContext } from "../../../actions/cleaning/index.js";
import { SubprogressPositionReservation, advancePositionFrom, type PositionTransitionInput } from "../../primitives/index.js";
import type { Correlation } from "../../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../../contracts/src/simulation-commit.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";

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
