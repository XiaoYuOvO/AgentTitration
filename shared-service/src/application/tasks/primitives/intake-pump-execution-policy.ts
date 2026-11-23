import type { DeviceDescriptor } from "../../../ports/device.js";
import type { SyringePumpUnit, SyringeIntakeTransition, SyringeIntakeCurrent, PumpDispatchBinding, SavedPumpObservation } from "./water-syringe-motion.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { PumpContextError } from "../../actions/transfer/index.js";
import type { IntakePumpAction, IntakePumpIdentityRequest } from "./intake-pump-execution.js";
import type { ActionContext } from "../../actions/core/index.js";

export abstract class IntakePumpExecutionPolicy<A extends IntakePumpAction> {
  abstract createReservation(input: IntakePumpInput): IntakePumpReservation;
  abstract matches(task: SimulationTaskEntity, request: IntakePumpIdentityRequest<A>): boolean;
  abstract inventoryId(task: SimulationTaskEntity): string;
  errorCode(error: unknown) { return error instanceof PumpContextError ? error.code : null; }
}

export type IntakePumpReservation = Readonly<{
  resources: DeviceDescriptor["resources"];
  unit: SyringePumpUnit;
  reservation: SyringeIntakeTransition;
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SyringeIntakeTransition;
}>;

export type IntakePumpInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
