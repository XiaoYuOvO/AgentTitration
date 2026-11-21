import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanLiftAfterContext } from "../../actions/standalone-clean-lift-after.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Progress = StandaloneCleanLiftAfterContext["progress"];
export class StandaloneCleanLiftAfterReservation extends SubprogressPositionReservation<Progress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): StandaloneCleanLiftAfterReservation {
    const before = StandaloneCleanLiftAfterContext.create(input, fixed);
    return new StandaloneCleanLiftAfterReservation(input, before, before.progress.node_id, unit => ({ ...before.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions }));
  }
}
