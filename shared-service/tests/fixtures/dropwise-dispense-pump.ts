import { NativeOperation } from "../../../contracts/src/device.js";
import { DropwiseDispenseValveReservation } from "../../src/application/tasks/transfer/dropwise-dispense-valve-transition.js";
import { DropwiseDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseDispenseValveInput, dropwiseDispenseValveRuntime } from "./dropwise-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";

export function createDropwiseDispensePumpInput(completed_intake = false) {
  const input = createDropwiseDispenseValveInput(completed_intake), reservation = DropwiseDispenseValveReservation.create(input), changes = reservation.reservation.changes;
  const settled = reservation.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 23000 }, waterValveBinding, createWaterValveObservation(reservation), fixtureId(7300));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 24000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id } });
}
export async function dropwiseDispensePumpRuntime(completed_intake = false) {
  const env = await dropwiseDispenseValveRuntime(completed_intake);
  try {
    const result = await new DropwiseDispenseValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Target valve failed: ${result.code}`);
    await env.command({ operation: NativeOperation.Ping, params: {} }); return env;
  } catch (error) { await env.port.close(); throw error; }
}
