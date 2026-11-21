import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { fixtureId } from "./action-context.js";
import { createCleanLiftAfterContext, cleanLiftAfterRuntime } from "./clean-lift-after.js";
import { createWaterPositionObservation, waterPositionBinding } from "./water-position.js";

export function createCleanDoneContext(independent = false) {
  const input = createCleanLiftAfterContext(independent), reservation = CleanPositionReservation.create(input), pending = reservation.reservation.changes;
  const result = reservation.settle({ ...input, task: pending[0].replacement, device: pending[1].replacement, now_ms: 8500 },
    waterPositionBinding, createWaterPositionObservation(reservation), fixtureId(5900));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 9000 };
}
export async function cleanDoneRuntime() {
  const env = await cleanLiftAfterRuntime();
  try {
    const result = await new CleanPositionExecutor(env.options).execute(env.request());
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Clean lift failed: ${result.code}`);
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
