import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import type { SubprogressPositionReservation } from "./subprogress-position-reservation.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { PositionQueryContext } from "./position-query-support.js";
import { type PositionTransitionInput, WaterPositionError } from "./position-transition-support.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PositionAction, PositionIdentityRequest } from "./position-execution.js";

export abstract class PositionExecutionPolicy<A extends PositionAction> {
  advanceControlChanged(_before: SimulationTaskEntity, _current: SimulationTaskEntity | null): boolean { return false; }
  abstract createReservation(input: PositionTransitionInput): PositionReservation;
  abstract createQuery(input: PositionTransitionInput): PositionQueryContext;
  abstract prepareAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation): SimulationPositionAdvanceDraft;
  abstract matches(task: SimulationTaskEntity, request: PositionIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof WaterPositionError ? error.code : null; }
}

export type PositionReservation = Pick<SubprogressPositionReservation<ActionProgress>, "unit" | "resources" | "reservation" | "settle">;
