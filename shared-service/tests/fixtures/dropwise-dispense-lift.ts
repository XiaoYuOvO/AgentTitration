import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { DropwiseDispensePumpReservation } from "../../src/application/tasks/transfer/dropwise-dispense-pump-transition.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseDispensePumpInput, dropwiseDispensePumpRuntime } from "./dropwise-dispense-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { waterPositionBinding } from "./water-position.js";

export function createDropwiseDispenseLiftInput(completed_intake = false, prepare?: (input: ReturnType<typeof createDropwiseDispensePumpInput>) => void) {
  const input = createDropwiseDispensePumpInput(completed_intake);
  prepare?.(input);
  const pump = DropwiseDispensePumpReservation.create(input), changes = pump.reservation.changes;
  const settled = pump.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 25000 },
    waterPumpBinding, createWaterPumpObservation(pump), fixtureId(7400));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement,
    execution_identity: { unit_id: waterPositionBinding.unit_id, operation_id: waterPositionBinding.operation_id }, now_ms: 26000 });
}
export async function dropwiseDispenseLiftRuntime(completed_intake = false) {
  const env = await dropwiseDispensePumpRuntime(completed_intake);
  try {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const result = await new DropwiseDispensePumpExecutor(env.options).execute(env.request());
    if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Dropwise dispense pump failed: ${result.code}`);
    await env.command({ operation: NativeOperation.Ping, params: {} });
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
