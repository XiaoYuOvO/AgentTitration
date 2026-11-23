import type { DeviceDescriptor } from "../../../ports/device.js";
import type { ValveInput, ValveUnit, ValveTransition, ValveDispatchBinding, SavedValveObservation } from "./valve-transition-support.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { ValveContextError } from "../../actions/transfer/index.js";
import type { ValveAction, ValveIdentityRequest } from "./valve-execution.js";

export abstract class ValveExecutionPolicy<A extends ValveAction> {
  abstract createReservation(input: ValveInput): ValveReservation;
  abstract matches(task: SimulationTaskEntity, request: ValveIdentityRequest<A>): boolean;
  errorCode(error: unknown) { return error instanceof ValveContextError ? error.code : null; }
}

export type ValveReservation = Readonly<{
  resources: DeviceDescriptor["resources"];
  unit: ValveUnit;
  reservation: ValveTransition;
  settle(current: ValveInput, binding: ValveDispatchBinding, saved: SavedValveObservation, commit_id: string): ValveTransition;
}>;
