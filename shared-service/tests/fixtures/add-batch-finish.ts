import { AddDispenseLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddDispenseLiftReservation } from "../../src/application/tasks/transfer/add-dispense-lift-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddDispenseLiftContext, addDispenseLiftRuntime } from "./add-dispense-lift.js";
import { createAddTargetPositionObservation } from "./add-target-position.js";
import { waterPositionBinding } from "./water-position.js";

export function createAddBatchFinishContext() {
  const input = createAddDispenseLiftContext(), reservation = AddDispenseLiftReservation.create(input), changes = reservation.reservation.changes;
  const result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement },
    waterPositionBinding, createAddTargetPositionObservation(reservation), fixtureId(7400));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 28000 };
}
export async function addBatchFinishRuntime() {
  const env = await addDispenseLiftRuntime();
  try {
    const result = await new AddDispenseLiftExecutor(env.options).execute(env.request());
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Add dispense lift failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
