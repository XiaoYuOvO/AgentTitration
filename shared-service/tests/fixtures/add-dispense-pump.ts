import { NativeOperation } from "../../../contracts/src/device.js";
import { AddDispenseValveReservation } from "../../src/application/tasks/transfer/add-dispense-valve-transition.js";
import { AddDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { createAddDispenseValveContext, addDispenseValveRuntime } from "./add-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";

export function createAddDispensePumpContext() {
  const input = createAddDispenseValveContext(), reservation = AddDispenseValveReservation.create(input), changes = reservation.reservation.changes;
  const result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 23000 },
    waterValveBinding, createWaterValveObservation(reservation), fixtureId(7200));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 24000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id } };
}
export async function addDispensePumpRuntime() {
  const env = await addDispenseValveRuntime();
  try {
    const result = await new AddDispenseValveExecutor(env.options).execute(env.request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Target valve failed: ${result.code}`);
    await env.command({ operation: NativeOperation.Ping, params: {} });
    return env;
  } catch (error) { await env.port.close(); throw error; }
}
