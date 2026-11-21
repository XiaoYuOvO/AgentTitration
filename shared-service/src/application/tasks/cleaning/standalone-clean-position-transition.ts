import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanPositionContext } from "../../actions/standalone-clean-position.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Progress = StandaloneCleanPositionContext["progress"];
export class StandaloneCleanPositionReservation extends SubprogressPositionReservation<Progress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): StandaloneCleanPositionReservation {
    const before = StandaloneCleanPositionContext.create(input, fixed);
    return new StandaloneCleanPositionReservation(input, before, before.progress.node_id, unit => ({ ...before.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions }));
  }
}
