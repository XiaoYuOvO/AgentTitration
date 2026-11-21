import { SubprogressPositionReservation } from "../primitives/subprogress-position-reservation.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { StandaloneCleanPostLiftContext } from "../../actions/standalone-clean-lift-after.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type Progress = StandaloneCleanPostLiftContext["progress"];
export class StandaloneCleanPostLiftReservation extends SubprogressPositionReservation<Progress> {
  static create(input: PositionTransitionInput, fixed?: ValidatedTaskDefinition): StandaloneCleanPostLiftReservation {
    const before = StandaloneCleanPostLiftContext.create(input, fixed);
    return new StandaloneCleanPostLiftReservation(input, before, before.progress.node_id, unit => ({ ...before.progress, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions }));
  }
}
