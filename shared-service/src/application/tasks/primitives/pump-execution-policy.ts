import type { DeviceDescriptor } from "../../../ports/device.js";
import type { SyringePumpUnit, PumpDispatchBinding, SavedPumpObservation } from "./water-syringe-motion.js";
import type { PumpTransition } from "./pump-transition-support.js";
import type { DeviceTransitionInput } from "../../actions/core/index.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PumpAction, PumpExecutionRequest } from "./pump-execution.js";

export abstract class PumpExecutionPolicy<A extends PumpAction> {
  abstract createReservation(input: DeviceTransitionInput): PumpReservation;
  abstract matches(task: SimulationTaskEntity, request: PumpExecutionRequest<A>): boolean;
}

export type PumpReservation = Readonly<{
  resources: DeviceDescriptor["resources"];
  unit: SyringePumpUnit;
  reservation: PumpTransition;
  settle(current: DeviceTransitionInput, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): PumpTransition;
}>;
